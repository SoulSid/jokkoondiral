// Fiches des preuves sur le disque, pour les instances sans PostgreSQL
// (STOCKAGE_SIGNALEMENTS=nocodb ou kobo).
//
//   PIECES_DIR/_index/<canal>/<piece_id>      fiche complète (JSON) : retrouve une pièce par son canal
//   PIECES_DIR/<chemin de la pièce>.json      copie lisible à côté de la pièce (format historique de C1)
//
// Publication atomique : la fiche est d'abord écrite en entier dans un fichier temporaire, puis
// publiée sous son nom définitif par un lien physique, qui échoue si le nom existe déjà (EEXIST).
// Ainsi, quand deux envois de la même pièce arrivent en même temps, un seul publie sa fiche,
// et l'autre ne peut jamais lire une fiche à moitié écrite. Une fiche n'est jamais réécrite.
// Moins protégé que PostgreSQL (pas de déclencheur de scellement) : la commande
// `pnpm preuves verifier` (PR 2) recalcule les empreintes pour détecter toute altération.

import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import type { EtatDepot } from '../stockage/types';
import type { Canal, DepotPreuves, Preuve, PreuveConnue, PreuvesManquantes, ResultatEnregistrement } from './types';

/** Identifiant de pièce utilisable comme nom de fichier : jamais de « / », « \ » ni de « .. ». */
const ID_SUR = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const DROITS_FICHE = 0o600;

/** Refuse un chemin absolu ou qui sortirait de PIECES_DIR. */
export function cheminSur(chemin: string): boolean {
  if (!chemin || isAbsolute(chemin)) return false;
  const n = normalize(chemin);
  return n !== '..' && !n.startsWith(`..${sep}`) && !n.split(/[\\/]/).includes('..');
}

export class DepotPreuvesDisque implements DepotPreuves {
  readonly nom = 'disque' as const;
  constructor(private racine: string) {}

  private entreeIndex(canal: Canal, piece_id: string): string {
    if (!ID_SUR.test(piece_id) || piece_id.includes('..')) throw new Error('identifiant de pièce refusé');
    return join(this.racine, '_index', canal, piece_id);
  }

  async trouver(canal: Canal, piece_id: string): Promise<PreuveConnue | null> {
    let contenu: string;
    try {
      contenu = await readFile(this.entreeIndex(canal, piece_id), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
    const fiche = JSON.parse(contenu) as Preuve;
    if (!fiche.id || !fiche.sha256 || !cheminSur(fiche.chemin)) throw new Error('index des preuves corrompu');
    return { id: fiche.id, instance_id: fiche.instance_id, sha256: fiche.sha256 };
  }

  async enregistrer(p: Preuve): Promise<ResultatEnregistrement> {
    if (!cheminSur(p.chemin)) throw new Error('chemin de pièce refusé');
    const index = this.entreeIndex(p.canal, p.piece_id);
    const texte = JSON.stringify(p, null, 2);
    await mkdir(dirname(index), { recursive: true });

    // 1. Fiche complète dans un fichier temporaire, 2. publication exclusive et atomique.
    const temporaire = `${index}.${randomUUID()}.tmp`;
    await writeFile(temporaire, texte, { flag: 'wx', mode: DROITS_FICHE });
    try {
      await link(temporaire, index);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return 'deja_presente';
      throw e;
    } finally {
      await unlink(temporaire).catch(() => {});
    }

    // 3. Copie lisible à côté de la pièce. Si elle existe déjà (ancienne version de C1), elle est conservée.
    const copie = join(this.racine, `${p.chemin}.json`);
    await mkdir(dirname(copie), { recursive: true });
    await writeFile(copie, texte, { flag: 'wx', mode: DROITS_FICHE }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e;
    });
    return 'ajoutee';
  }

  /** Le dépôt disque ne connaît pas les signalements (principal Kobo) : comparaison impossible ici. */
  async manquantes(): Promise<PreuvesManquantes[] | null> {
    return null;
  }

  async verifier(): Promise<EtatDepot> {
    try {
      await mkdir(join(this.racine, '_index'), { recursive: true });
      return { nom: 'disque', role: 'preuves', ok: true };
    } catch (e) {
      return { nom: 'disque', role: 'preuves', ok: false, detail: (e as Error).message };
    }
  }
}
