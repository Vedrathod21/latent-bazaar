#!/bin/bash
# Tail logcat for Latent Bazaar tags on all connected devices
TAGS="LatentBazaar:I LatentBazaarFG:I LatentONNX:I *:S"
adb devices | awk 'NR>1 && $2=="device"{print $1}' | while read -r serial; do
  echo "=== $serial ==="
  adb -s "$serial" logcat -c
  adb -s "$serial" logcat -s $TAGS &
done
wait
