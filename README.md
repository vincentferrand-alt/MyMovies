# MyMovies

Application web installable (PWA) pour suivre mes **films et séries** : ceux que j'ai **vus** et ceux **à voir**.

- Bouton **+** : choisir Film ou Série, taper le titre, choisir le bon résultat. Affiche, synopsis, acteurs, réalisateur/créateurs, genres, durée ou saisons et note TMDB sont récupérés automatiquement.
- Ma note (étoiles) et mon avis, tout de suite ou plus tard.
- Tris et filtres : date d'ajout, titre, année, ma note, note TMDB, genre ; recherche par titre, acteur ou réalisateur. Toucher un acteur ouvre la liste de ses titres dans ma base et sa filmographie.
- **Pour moi** : propositions calculées à partir de mon **profil de goûts** (notes, coups de cœur, genres, thèmes, réalisateurs, acteurs), avec un pourcentage d'affinité et la raison. Le profil se consulte et s'ajuste (plus / moins / jamais) dans `#/gouts` ; calcul dans `js/taste.js`, sur l'appareil.
- **Personnaliser** (`#/perso`) : ambiance, couleur, taille des affiches, page d'accueil, ordre et choix des onglets, tri et affichage à l'ouverture, rubriques à masquer. Réglages dans `js/config.js`, partagés entre appareils par la synchro (le plus récent gagne, réglage par réglage).
- **Sorties** : prochains épisodes et nouvelles saisons de mes séries, films à venir.
- **Devine le film** (Bonus, `js/game.js`) : une image sans titre, un film ou une série à trouver (films, séries ou les deux). De 1 à 6 joueurs sur le même écran (buzzer ou chacun son tour), indices qui coûtent des points, podium, palmarès, et un film du jour commun à tous avec série et partage.
- Données stockées sur l'appareil (IndexedDB), avec **Exporter / Importer** en JSON dans les Réglages.

## Technique

- Site statique (HTML/CSS/JS sans build) + fonctions serverless Vercel dans `api/`.
- `api/tmdb.js` : proxy vers l'API TMDB. La clé reste côté serveur.
- `api/sync.js` : synchro entre appareils (Upstash Redis), clé = empreinte SHA-256 d'un code choisi dans Réglages.
- `api/omdb.js` : notes IMDb / Rotten Tomatoes / Metacritic, inactif tant que la clé n'existe pas.

### Variables d'environnement (Vercel)

| Nom | Obligatoire | Rôle |
| --- | --- | --- |
| `TMDB_API_KEY` | oui | Clé API v3 TMDB (un jeton v4 « Read Access Token » marche aussi) |
| `OMDB_API_KEY` | non | Active les notes IMDb et Rotten Tomatoes sur les fiches |
| `REDIS_URL` (ou paire `*_REST_API_URL` / `*_REST_API_TOKEN` Upstash) | non | Synchro entre appareils, ajoutée automatiquement quand une base Redis est reliée au projet Vercel |

Après l'ajout ou la modification d'une variable, relancer un déploiement sur Vercel.

### Installer sur iPhone / iPad

Ouvrir le site dans **Safari** → bouton **Partager** → **Sur l'écran d'accueil** → **Ajouter**.

---

This product uses the TMDB API but is not endorsed or certified by TMDB.
