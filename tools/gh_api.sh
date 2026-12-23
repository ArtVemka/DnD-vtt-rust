#!/bin/bash
# helper: call GitHub API with stored credential. usage: gh_api.sh METHOD PATH [json_body] [out_file]
M=$1; P=$2; B=$3; O=$4
TOKEN=*** 'protocol=https\nhost=github.com\n' | git credential fill | sed -n 's/^password=//p')
if [ "$M" = "GET" ] || [ "$M" = "DELETE" ]; then
  curl -s -X "$M" -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" "https://api.github.com$P"
elif [ -n "$O" ]; then
  curl -s -X "$M" -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" --data-binary @"$B" "https://api.github.com$P"
else
  curl -s -X "$M" -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" --data-binary "$B" "https://api.github.com$P"
fi