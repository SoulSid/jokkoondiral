// Coffre des preuves (M2) en ligne de commande. Lit la même configuration que le serveur
// (.env à la racine du dépôt : STOCKAGE_PREUVES, PIECES_DIR, accès NocoDB ou PostgreSQL).
//
//   pnpm --filter webhooks preuves reprendre     importe les pièces reçues avant le coffre (.json de C1)
//   pnpm --filter webhooks preuves manquantes    signalements dont des pièces annoncées manquent
//
// Code de sortie 1 si la reprise trouve un écart d'empreinte ou une fiche illisible.

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { reprendre } from '../src/preuves/reprise';
import { configurerStockage } from '../src/stockage';

const racine = resolve(__dirname, '../../..');
if (existsSync(join(racine, '.env'))) process.loadEnvFile(join(racine, '.env'));

const [commande] = process.argv.slice(2).filter((a) => a !== '--');

const USAGE = 'Usage : pnpm --filter webhooks preuves <reprendre | manquantes>';

async function principal(): Promise<number> {
  if (commande !== 'reprendre' && commande !== 'manquantes') {
    console.log(USAGE);
    return commande ? 1 : 0;
  }
  const { preuves } = await configurerStockage(process.env);
  switch (commande) {
    case 'reprendre': {
      const dossier = process.env.PIECES_DIR || 'pieces';
      console.log(`Reprise des pièces de ${dossier} vers le dépôt ${preuves.nom}…`);
      const r = await reprendre(dossier, preuves, console.log);
      console.log(`Importées : ${r.importees} · déjà présentes : ${r.deja_presentes} · écarts : ${r.ecarts.length} · erreurs : ${r.erreurs.length}`);
      for (const e of r.ecarts) console.log(`  ÉCART ${e.chemin}\n    attendu ${e.sha256_attendu}\n    calculé ${e.sha256_calcule}`);
      return r.ecarts.length || r.erreurs.length ? 1 : 0;
    }
    case 'manquantes': {
      const liste = await preuves.manquantes();
      if (liste === null) {
        console.log(`Le dépôt ${preuves.nom} ne connaît pas les signalements : comparaison impossible (principal Kobo).`);
        return 0;
      }
      if (!liste.length) console.log('Aucune pièce manquante.');
      for (const m of liste) console.log(`${m.numero_suivi ?? m.instance_id}\t${m.pieces_recues}/${m.pieces_attendues} reçue(s), ${m.pieces_manquantes} manquante(s)`);
      return 0;
    }
  }
}

principal()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(`Erreur : ${(e as Error).message}`);
    process.exit(1);
  });
