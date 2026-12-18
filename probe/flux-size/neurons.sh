#!/usr/bin/env bash
# --- readFluxNeurons start ---
# Prints "<calls> <neurons>" for the flux model today from Cloudflare AI analytics (neurons rounded down).
readFluxNeurons() {
  local day
  day=$(date -u +%F)
  local query='query($acc: string, $d: string) { viewer { accounts(filter: {accountTag: $acc}) { aiInferenceAdaptiveGroups(limit: 10000, filter: {date_geq: $d, date_leq: $d}) { count sum { totalNeurons } dimensions { modelId } } } } }'
  local body
  body=$(jq -n --arg q "$query" --arg acc "$CF_ACCOUNT" --arg d "$day" '{query: $q, variables: {acc: $acc, d: $d}}')
  curl -s -X POST -H "Authorization: Bearer $CF_TOKEN" -H "Content-Type: application/json" \
    "https://api.cloudflare.com/client/v4/graphql" -d "$body" |
    jq -r '[.data.viewer.accounts[0].aiInferenceAdaptiveGroups[] | select(.dimensions.modelId == "@cf/black-forest-labs/flux-2-klein-4b")] | "\(map(.count) | add // 0) \(map(.sum.totalNeurons) | add // 0 | floor)"'
}
# --- readFluxNeurons end ---

readFluxNeurons
