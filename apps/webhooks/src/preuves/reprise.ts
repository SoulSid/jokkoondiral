// Reprise des pièces reçues avant le coffre des preuves (collecte C1, v0.1) : chaque photo était
// rangée dans PIECES_DIR/<signalement>/<piece>.<ext> avec un fichier .json à côté
// (instance_id, piece_id, type, taille, sha256, observateur_code, recue_le).
//
// reprendre() parcourt PIECES_DIR et enregistre une fiche dans le dépôt configuré pour chaque pièce
// qui n'y est pas encore. Elle est idempotente (relancée, elle ne crée aucun doublon) et ne
// modifie jamais un fichier. L'empreinte est recalculée : une pièce dont le contenu ne correspond
// plus à l'empreinte notée à sa réception n'est PAS importée, elle est signalée comme écart.

import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { empreinte, TYPES_PAR_DEFAUT } from './coffre';
import type { Canal, DepotPreuves, Nature, Preuve } from './types';

export interface RapportReprise {
  importees: number;
  deja_presentes: number;
  /** Pièces dont le contenu ne correspond plus à l'empreinte d'origine : non importées. */
  ecarts: Array<{ chemin: string; sha256_attendu: string; sha256_calcule: string }>;
  /** Fiches illisibles, incomplètes ou dont la pièce a disparu : non importées. */
  erreurs: Array<{ chemin: string; detail: string }>;
}

interface FicheAncienne {
  id?: string;
  instance_id?: string;
  canal?: Canal;
  piece_id?: string;
  nature?: Nature;
  type?: string;
  type_mime?: string;
  sha256?: string;
  observateur_code?: string | null;
  appareil_id?: string | null;
  recue_le?: string;
}

const natureDe = (type: string): Nature =>
  TYPES_PAR_DEFAUT[type]?.nature ?? (type.startsWith('audio/') ? 'audio' : type.startsWith('video/') ? 'video' : type.startsWith('image/') ? 'photo' : 'document');

export async function reprendre(racine: string, depot: DepotPreuves, journal: (m: string) => void = () => {}): Promise<RapportReprise> {
  const rapport: RapportReprise = { importees: 0, deja_presentes: 0, ecarts: [], erreurs: [] };
  let dossiers: string[];
  try {
    dossiers = (await readdir(racine, { withFileTypes: true })).filter((d) => d.isDirectory() && d.name !== '_index').map((d) => d.name).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return rapport; // aucune pièce reçue
    throw e;
  }

  for (const dossier of dossiers) {
    const fiches = (await readdir(join(racine, dossier))).filter((f) => f.endsWith('.json')).sort();
    for (const nomFiche of fiches) {
      const chemin = `${dossier}/${nomFiche.slice(0, -'.json'.length)}`;
      try {
        const f = JSON.parse(await readFile(join(racine, dossier, nomFiche), 'utf8')) as FicheAncienne;
        const type = f.type_mime ?? f.type;
        if (!f.instance_id || !f.piece_id || !type || !f.sha256 || !f.recue_le) throw new Error('fiche incomplète');
        const canal: Canal = f.canal ?? 'collect';

        if (await depot.trouver(canal, f.piece_id)) {
          rapport.deja_presentes++;
          continue;
        }
        const contenu = await readFile(join(racine, chemin));
        const calcule = empreinte(contenu);
        if (calcule !== f.sha256) {
          rapport.ecarts.push({ chemin, sha256_attendu: f.sha256, sha256_calcule: calcule });
          journal(`⚠️ Écart d'empreinte, pièce NON importée : ${chemin}`);
          continue;
        }
        const preuve: Preuve = {
          id: f.id ?? randomUUID(),
          instance_id: f.instance_id,
          canal,
          piece_id: f.piece_id,
          nature: f.nature ?? natureDe(type),
          type_mime: type,
          taille: contenu.length,
          sha256: calcule,
          chemin,
          observateur_code: f.observateur_code ?? null,
          appareil_id: f.appareil_id ?? null,
          // Heure de réception d'origine, notée par le serveur à l'époque : c'est elle qui fait foi.
          recue_le: new Date(f.recue_le).toISOString(),
        };
        if ((await depot.enregistrer(preuve)) === 'ajoutee') rapport.importees++;
        else rapport.deja_presentes++;
      } catch (e) {
        rapport.erreurs.push({ chemin, detail: (e as Error).message });
        journal(`❌ ${chemin} : ${(e as Error).message}`);
      }
    }
  }
  return rapport;
}
