# ♠ Poker entre potes

Un **Texas Hold'em en ligne** pour jouer entre amis, directement dans le navigateur (ordinateur, tablette, téléphone).
Tu crées une table privée, tu envoies le lien, et c'est parti. Pas de compte, pas d'argent réel, que du fun.

## Ce qu'il y a dedans

**Le jeu**
- Texas Hold'em **No-Limit** complet et conforme aux règles : bouton, blindes (y compris en tête-à-tête), antes,
  relance minimale, all-in incomplets qui ne rouvrent pas les enchères, **pots annexes**, mise non suivie rendue,
  partage du pot et jeton impair, ordre d'abattage.
- Variantes bonus : Hold'em **Pot-Limit** et **Omaha Pot-Limit** (4 cartes, exactement 2 à utiliser).
- **Partie libre** (cash game) avec recaves, ou **tournoi** (Sit & Go) avec blindes qui montent à chaque niveau,
  inscription tardive, classement des éliminés et podium final.
- Mélange cryptographiquement sûr (`crypto.randomInt`), serveur qui fait autorité : les cartes des adversaires ne
  sont jamais envoyées à ton navigateur avant l'abattage. Impossible de tricher en inspectant la page.

**L'expérience**
- Table animée : distribution, cartes retournées, jetons qui volent vers le pot puis vers le gagnant,
  les 5 cartes gagnantes mises en valeur, confettis pour les grosses mains.
- **% de chances de gagner affichés pendant les all-in** (calcul exact ou Monte-Carlo).
- Le nom de ta main en direct (« Double paire, Rois et Sept »).
- Boutons de mise rapide (2,5 BB, ½ pot, ¾ pot, pot, tapis), curseur, **pré-actions** (check/coucher, suivre tout…),
  raccourcis clavier (`F` coucher, `C` check/suivre, `R` relancer, `↑`/`↓` ajuster).
- Minuteur par coup avec **réserve de temps** (+30 s), joueurs absents passés automatiquement.
- **Chat** avec bulles au-dessus des joueurs, **réactions** emoji, sons synthétisés (désactivables).
- **Historique des mains** (téléchargeable) avec **replay animé** de chaque main sur une mini-table,
  **cote du pot** affichée quand tu dois suivre, **classement** (+/−, recaves), **statistiques** (VPIP, relance préflop,
  plus gros pot, meilleure main…).
- 🐇 **Rabbit hunt** : quand tout le monde s'est couché, on peut voir les cartes qui seraient sorties.
- ✌️ **Run it twice** : quand les joueurs sont à tapis avant la river, ils peuvent voter pour tirer le tableau
  deux fois — chaque pot est partagé moitié-moitié entre les deux tableaux (moins de « bad beat » rageants).
- **Bots** avec 4 personnalités (prudent, solide, agressif, curieux) pour compléter la table ou s'entraîner.
- **Reconnexion automatique** : si ton téléphone perd le réseau, tu retrouves ta place et tes jetons.
- Interface entièrement en français, pensée pour le mobile, jeu 4 couleurs optionnel, affichage en BB,
  **couleurs de tapis et dos de cartes** au choix, aide-mémoire du classement des mains (bouton ❓).
- **Tables sauvegardées** : si le serveur redémarre, les tables reviennent en pause avec les tapis de chacun.

**L'hôte** (celui qui crée la table) peut : lancer/mettre en pause la partie, modifier les réglages (blindes, temps,
jeu…), ajouter des bots, ajuster un tapis, exclure quelqu'un, transmettre le rôle d'hôte, relancer une nouvelle partie.

---

## Jouer en ligne avec tes amis

Il faut qu'un serveur tourne quelque part. Trois options, de la plus simple à la plus durable.

### Option 1 — Depuis ton ordinateur, ce soir, en 2 minutes (gratuit)

Pré-requis : [Node.js](https://nodejs.org) 18 ou plus, et l'outil gratuit `cloudflared` (aucun compte nécessaire) :

- Windows : `winget install --id Cloudflare.cloudflared`
- macOS : `brew install cloudflared`
- Linux : [page de téléchargement](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)

Puis, dans le dossier du projet :

```bash
npm install
```

```bash
npm run share
```

Une adresse du type `https://quelque-chose.trycloudflare.com` s'affiche : envoie-la à tes amis.
Garde la fenêtre ouverte pendant la partie (si ton PC s'éteint, la table disparaît).

> Vous êtes tous sur le même Wi-Fi ? `npm start` suffit : tes amis vont sur `http://<ip-de-ton-pc>:3000`.

### Option 2 — Hébergé gratuitement sur Render (accessible 24 h/24)

1. Crée un compte sur [render.com](https://render.com) et connecte ton GitHub.
2. **New → Blueprint**, choisis ce dépôt : le fichier `render.yaml` configure tout automatiquement.
3. Au bout de 2-3 minutes tu obtiens une adresse `https://poker-entre-potes-xxxx.onrender.com`.

À savoir sur l'offre gratuite : le serveur s'endort après ~15 min sans visite (le premier chargement prend alors
~30 s) et les tables en cours sont perdues à ce moment-là. Pour une soirée poker, aucun souci.

### Option 3 — Docker / ton propre serveur

```bash
docker build -t poker .
```

```bash
docker run -d -p 3000:3000 -v poker-data:/app/data --restart unless-stopped poker
```

Fonctionne aussi tel quel sur Railway, Fly.io, un VPS… (variable `PORT` respectée). Derrière un reverse-proxy
(nginx, Caddy), pense à autoriser les WebSockets.

---

## Comment ça se passe

1. Choisis ton pseudo et ton avatar, puis **Créer la table** (ou un préréglage : partie libre, tournoi express, tournoi classique).
2. Partage le lien d'invitation (`/t/CODE`) ou le code à 5 lettres.
3. Chacun clique sur **S'asseoir**. Pas assez nombreux ? Ajoute des 🤖 bots.
4. L'hôte clique sur **Lancer la partie**. Les mains s'enchaînent toutes seules.

En partie libre, un joueur à sec peut **se recaver** ; le classement calcule les gains et pertes de chacun.
Si tu te lèves, ton tapis est gardé de côté : tu le retrouves en te rasseyant.

---

## Pour les développeurs

```bash
npm install
```

```bash
npm run dev
```

```bash
npm test
```

- `server/game/cards.js` — paquet, évaluateur de mains (5 à 7 cartes, Omaha), noms des mains en français
- `server/game/table.js` — moteur de table pur (aucun réseau, aucun minuteur) : blindes, enchères, pots annexes, abattage
- `server/game/equity.js` — calcul d'équité (énumération exacte ou Monte-Carlo)
- `server/game/bot.js` — IA des bots
- `server/room.js` — une table en ligne : membres, sièges, minuteurs, tournoi, statistiques, chat, diffusion de l'état
- `server/index.js` — serveur HTTP + Socket.IO
- `public/` — client web sans étape de build (HTML/CSS/JS modules)

Les tests couvrent l'évaluateur (dont une vérification statistique des fréquences des mains), les règles d'enchères
et de pots annexes, un fuzz de 3 000 mains aléatoires vérifiant la conservation des jetons, et des parties complètes
via de vrais sockets (partie libre et tournoi jusqu'au vainqueur).

Variables d'environnement :

- `PORT` — port HTTP (3000 par défaut)
- `DATA_DIR` — dossier où les tables sont sauvegardées (`./data` par défaut ; `/app/data` dans Docker, à monter en volume)
- `PERSIST=0` — désactive la sauvegarde des tables

Licence MIT. Aucun argent réel : ce jeu est fait pour s'amuser entre amis.
