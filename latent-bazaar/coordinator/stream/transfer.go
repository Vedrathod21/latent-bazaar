package stream

import (
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"sync"
	"time"
)

// Protocol IDs (libp2p-style)
const (
	ProtocolTransfer = "/latentbazaar/transfer/1.0.0"
	ProtocolCompute  = "/latentbazaar/compute/1.0.0"
	MaxFrameSize     = 16 << 20 // 16 MiB
)

// Frame is length-prefixed: [u32 BE length][payload]
func WriteFrame(w io.Writer, payload []byte) error {
	if len(payload) > MaxFrameSize {
		return fmt.Errorf("frame too large: %d", len(payload))
	}
	var hdr [4]byte
	binary.BigEndian.PutUint32(hdr[:], uint32(len(payload)))
	if _, err := w.Write(hdr[:]); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

func ReadFrame(r io.Reader) ([]byte, error) {
	var hdr [4]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(hdr[:])
	if n > MaxFrameSize {
		return nil, fmt.Errorf("frame too large: %d", n)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, err
	}
	return buf, nil
}

// Hub is an in-process / TCP stream hub for blob transfer between peers.
// Production: replace with libp2p host.NewStream(ctx, peer, ProtocolTransfer).
type Hub struct {
	mu      sync.RWMutex
	blobs   map[string][]byte // cid -> data
	addr    string
	ln      net.Listener
	running bool
}

func NewHub() *Hub {
	return &Hub{blobs: make(map[string][]byte)}
}

func (h *Hub) Put(cid string, data []byte) {
	h.mu.Lock()
	h.blobs[cid] = data
	h.mu.Unlock()
}

func (h *Hub) Get(cid string) ([]byte, bool) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	d, ok := h.blobs[cid]
	return d, ok
}

func (h *Hub) Listen(addr string) error {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	h.ln = ln
	h.addr = ln.Addr().String()
	h.running = true
	go h.acceptLoop()
	return nil
}

func (h *Hub) Addr() string { return h.addr }

func (h *Hub) Close() error {
	h.running = false
	if h.ln != nil {
		return h.ln.Close()
	}
	return nil
}

func (h *Hub) acceptLoop() {
	for h.running {
		conn, err := h.ln.Accept()
		if err != nil {
			return
		}
		go h.handleConn(conn)
	}
}

// Simple request/response: client sends "GET <cid>\n" frame, server replies with blob frame or empty.
func (h *Hub) handleConn(c net.Conn) {
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(30 * time.Second))
	req, err := ReadFrame(c)
	if err != nil {
		return
	}
	// Expect: GET <cid>
	var cid string
	if len(req) > 4 && string(req[:4]) == "GET " {
		cid = string(req[4:])
	}
	data, ok := h.Get(cid)
	if !ok {
		_ = WriteFrame(c, []byte{})
		return
	}
	_ = WriteFrame(c, data)
}

// Fetch pulls a blob from a remote stream hub.
func Fetch(addr, cid string) ([]byte, error) {
	c, err := net.DialTimeout("tcp", addr, 5*time.Second)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(30 * time.Second))
	if err := WriteFrame(c, []byte("GET "+cid)); err != nil {
		return nil, err
	}
	return ReadFrame(c)
}
