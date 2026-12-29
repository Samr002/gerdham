#!/bin/sh
# Copy renewed cert for coturn (it runs as user turnserver and cannot read /etc/letsencrypt).
D=/etc/gerdham/tls; mkdir -p $D
cp /etc/letsencrypt/live/gerdham.example.com/fullchain.pem /etc/letsencrypt/live/gerdham.example.com/privkey.pem $D/
chown -R turnserver: $D; chmod 600 $D/*.pem
systemctl try-restart gerdham-turn
