#!/bin/bash
# Writes ios/Config/Local.xcconfig: the Apple team, the bundle id and the site's
# address. They stay on this Mac, because the repository is public. Run it once,
# and again to change the address.

set -euo pipefail
cd "$(dirname "$0")"

if [[ "$(uname)" != "Darwin" ]]; then
  echo "Run this on the Mac that has Xcode."
  exit 1
fi

# Xcode keeps a certificate in the Keychain once it has signed an app, and the
# team is named in it.
teams=$(
  security find-certificate -a -c "Apple Development" -p 2>/dev/null |
    awk '/BEGIN CERTIFICATE/ { pem = "" } { pem = pem $0 "\n" }
         /END CERTIFICATE/ { cmd = "openssl x509 -noout -subject"; printf "%s", pem | cmd; close(cmd) }' |
    sed -nE 's/.*OU ?= ?([A-Z0-9]{10}).*/\1/p' | sort -u || true
)

if [[ -z "$teams" ]]; then
  echo "I couldn't find your Apple team on this Mac."
  echo "In Xcode, open Settings, then Accounts, and check your Apple account is there."
  echo "Then run any app on your iPhone once from Xcode, and run this again."
  exit 1
fi

if [[ $(wc -l <<<"$teams") -gt 1 ]]; then
  echo "This Mac has more than one Apple team:"
  echo "$teams"
  read -r -p "Type the one to use: " team
  if ! grep -qx "$team" <<<"$teams"; then
    echo "That isn't one of them. Nothing was changed."
    exit 1
  fi
else
  team=$teams
fi

read -r -p "Your TV Tracker address (copy it from the browser): " address
host=${address#*://}
host=${host%%/*}
host=$(tr -d '[:space:]' <<<"$host" | tr '[:upper:]' '[:lower:]')
if [[ ! "$host" =~ ^[a-z0-9.-]+\.[a-z]+$ ]]; then
  echo "That doesn't look like a web address. Nothing was changed."
  exit 1
fi

# Signed out is the right answer here: it means this is TV Tracker.
if ! curl -s --max-time 20 "https://$host/api/v1/me" | grep -q '"signed_out"'; then
  echo "https://$host didn't answer like TV Tracker does. Nothing was changed."
  echo "Check the address, and use the one you normally open, not a preview."
  exit 1
fi

# Notifications need the paid membership, and its app has an id of its own.
bundle=com.tvtracker.$(tr '[:upper:]' '[:lower:]' <<<"$team")
push=NO
read -r -p "Is that team in the paid Apple Developer Program? [y/N] " paid
if [[ "$paid" == [yY]* ]]; then push=YES; else bundle=$bundle.dev; fi

cat >Config/Local.xcconfig <<EOF
DEVELOPMENT_TEAM = $team
APP_BUNDLE_ID = $bundle
API_HOST = $host
PUSH = $push
EOF

echo "Done. The app will use https://$host."
if [[ $push == YES ]]; then
  echo "For the server: APNS_TEAM_ID is $team and APNS_TOPIC is $bundle."
fi
