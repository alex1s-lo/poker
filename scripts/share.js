#!/usr/bin/env node
'use strict';
/**
 * Lance le serveur ET ouvre un tunnel public gratuit (Cloudflare Quick Tunnel)
 * pour jouer avec des amis depuis ton propre ordinateur, sans hébergement.
 *
 *   npm run share
 *
 * Pré-requis : l'outil "cloudflared" (gratuit, sans compte)
 *   Windows : winget install --id Cloudflare.cloudflared
 *   macOS   : brew install cloudflared
 *   Linux   : https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
 */
const { spawn } = require('child_process');
const { createServer } = require('../server/index');

const PORT = Number(process.env.PORT) || 3000;
const { server } = createServer();

server.listen(PORT, () => {
  console.log(`\n♠ Serveur lancé sur http://localhost:${PORT}`);
  console.log('⏳ Ouverture du tunnel public Cloudflare…\n');
  let tunnel;
  try {
    tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    return missing();
  }
  let shown = false;
  const onData = buf => {
    const m = String(buf).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && !shown) {
      shown = true;
      const line = '═'.repeat(m[0].length + 4);
      console.log(`╔${line}╗`);
      console.log(`║  ${m[0]}  ║`);
      console.log(`╚${line}╝`);
      console.log('\n👉 Envoie cette adresse à tes amis : crée une table, puis partage le lien d\'invitation.');
      console.log('   (Laisse cette fenêtre ouverte pendant la partie. Ctrl+C pour tout arrêter.)\n');
    }
  };
  tunnel.stdout.on('data', onData);
  tunnel.stderr.on('data', onData);
  tunnel.on('error', missing);
  tunnel.on('exit', code => {
    if (!shown) missing();
    else console.log('Tunnel fermé (code ' + code + ').');
  });
  const stop = () => { try { tunnel.kill(); } catch (e) { /* */ } process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
});

function missing() {
  console.log("⚠  Impossible de lancer « cloudflared ». Installe-le (gratuit, sans compte) :");
  console.log('   Windows : winget install --id Cloudflare.cloudflared');
  console.log('   macOS   : brew install cloudflared');
  console.log('   Linux   : voir https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
  console.log(`\nLe serveur tourne quand même en local : http://localhost:${PORT}`);
  console.log('(Tes amis sur le même Wi-Fi peuvent utiliser http://<ton-ip-locale>:' + PORT + ')\n');
}
