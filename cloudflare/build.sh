#!/bin/sh
# Build del cruscotto Yrols per Cloudflare Workers (rifà .github/workflows/pages.yml).
# Il sito sta alla radice; /callback/ è la pagina di ritorno di Enable Banking e Google.
# Le dipendenze npm le installa Workers Builds prima di questo comando.
set -eu
cd "$(dirname "$0")/.."
# Progetto Supabase "Demo IPA", schema yrols: la chiave publishable è fatta per stare nel browser.
export VITE_BASE="${VITE_BASE:-/}"
export VITE_SUPABASE_URL="${VITE_SUPABASE_URL:-https://exchjppslwhbnbzuhfqs.supabase.co}"
export VITE_SUPABASE_ANON_KEY="${VITE_SUPABASE_ANON_KEY:-sb_publishable_SxSgB8SFGXBxN2HzQBQfFA_ppbgB_ZT}"
npm run build -w apps/web
rm -rf dist && mkdir dist
cp -r apps/web/dist/. dist/
cp -r connectors/enable-banking/pages/callback dist/callback
echo "Sito pronto in dist/"
