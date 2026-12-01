// Fiches des preuves dans PostgreSQL : table `evidences` (infra/postgres/04-preuves.sql).
//
// La table est scellée par un déclencheur : une fiche enregistrée ne peut plus être modifiée
// ni supprimée. Ce dépôt ne fait donc que des INSERT, et ne lit que les colonnes autorisées
// au rôle jk_collecte (id, instance_id, canal, piece_id, sha256).

import type { Requeteur } from '../stockage/postgres';
import type { EtatDepot } from '../stockage/types';
import type { Canal, DepotPreuves, Preuve, PreuveConnue, PreuvesManquantes, ResultatEnregistrement } from './types';

export class DepotPreuvesPostgres implements DepotPreuves {
  readonly nom = 'postgres' as const;
  constructor(private db: Requeteur) {}

  async trouver(canal: Canal, piece_id: string): Promise<PreuveConnue | null> {
    const { rows } = await this.db.query<PreuveConnue>(
      'SELECT id, instance_id, sha256 FROM evidences WHERE canal = $1 AND piece_id = $2 LIMIT 1',
      [canal, piece_id],
    );
    return rows[0] ? { id: String(rows[0].id), instance_id: rows[0].instance_id, sha256: rows[0].sha256 } : null;
  }

  async enregistrer(p: Preuve): Promise<ResultatEnregistrement> {
    // ON CONFLICT : deux envois simultanés de la même pièce ne créent jamais deux fiches,
    // et la première fiche n'est jamais remplacée.
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO evidences (id, instance_id, canal, piece_id, nature, type_mime, taille, sha256, chemin, observateur_code, appareil_id, recue_le)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (canal, piece_id) DO NOTHING
       RETURNING id`,
      [p.id, p.instance_id, p.canal, p.piece_id, p.nature, p.type_mime, p.taille, p.sha256, p.chemin, p.observateur_code ?? null, p.appareil_id ?? null, p.recue_le],
    );
    return rows.length ? 'ajoutee' : 'deja_presente';
  }

  async manquantes(limite = 500): Promise<PreuvesManquantes[]> {
    const { rows } = await this.db.query<Record<string, unknown>>(
      'SELECT instance_id, numero_suivi, pieces_attendues, pieces_recues, pieces_manquantes FROM preuves_manquantes ORDER BY instance_id LIMIT $1',
      [limite],
    );
    return rows.map(versManquante);
  }

  async verifier(): Promise<EtatDepot> {
    try {
      await this.db.query('SELECT id FROM evidences LIMIT 1');
      return { nom: 'postgres', role: 'preuves', ok: true };
    } catch (e) {
      return { nom: 'postgres', role: 'preuves', ok: false, detail: (e as Error).message };
    }
  }
}

/** Normalise une ligne de la vue preuves_manquantes (nombres renvoyés en texte par certains pilotes). */
export const versManquante = (l: Record<string, unknown>): PreuvesManquantes => ({
  instance_id: String(l.instance_id),
  numero_suivi: (l.numero_suivi as string) ?? null,
  pieces_attendues: Number(l.pieces_attendues),
  pieces_recues: Number(l.pieces_recues),
  pieces_manquantes: Number(l.pieces_manquantes),
});
