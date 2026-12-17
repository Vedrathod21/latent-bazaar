#!/bin/bash
set -e
echo "Latent Bazaar — Dev Setup (Cloud Dynasty)"
cd "$(dirname "$0")/.."
cd coordinator
go mod tidy
echo "Coordinator ready. Run: go run ."
echo "Then: python3 ../tests/test_coordinator.py"
echo "And:  python3 ../simulator/five_phone_sim.py"
