// Fiches des preuves dans NocoDB (dépôt par défaut, comme les signalements : ADR-0011).
//
// La table `evidences` est créée par infra/postgres/04-preuves.sql dans la base sur laquelle
// s'appuie NocoDB : son déclencheur de scellement et sa contrainte d'unicité (canal, piece_id)
// s'appliquent donc aussi aux écritures faites par l'API NocoDB.
//
// L'API NocoDB n'offre pas d'insertion conditionnelle atomique : si deux envois de la même pièce
// arrivent en même temps, le second est refusé par la contrainte d'unicité ; on vérifie alors que
// la fiche existe bien avant de répondre « déjà présente ».

import type { ClientNocoDB } from '../stockage/nocodb';
import type { EtatDepot } from '../stockage/types';
import { versManquante } from './depot-postgres';
import type { Canal, DepotPreuves, Preuve, PreuveConnue, PreuvesManquantes, ResultatEnregistrement } from './types';

const TABLE = 'evidences';

export class DepotPreuvesNocoDB implements DepotPreuves {
  readonly nom = 'nocodb' as const;
  constructor(private client: ClientNocoDB) {}

  async trouver(canal: Canal, piece_id: string): Promise<PreuveConnue | null> {
    const [l] = await this.client.lister(TABLE, { canal, piece_id });
    return l ? { id: String(l.id), instance_id: String(l.instance_id), sha256: String(l.sha256) } : null;
  }

  async enregistrer(p: Preuve): Promise<ResultatEnregistrement> {
    if (await this.trouver(p.canal, p.piece_id)) return 'deja_presente';
    try {
      await this.client.creer(TABLE, { ...p, observateur_code: p.observateur_code ?? null, appareil_id: p.appareil_id ?? null });
      return 'ajoutee';
    } catch (e) {
      // Envoi simultané : l'autre requête a créé la fiche la première (contrainte d'unicité).
      if (await this.trouver(p.canal, p.piece_id)) return 'deja_presente';
      throw e;
    }
  }

  /** Vue preuves_manquantes (infra/postgres/05-preuves-manquantes.sql), lue comme une table par NocoDB. */
  async manquantes(limite = 500): Promise<PreuvesManquantes[]> {
    return (await this.client.lister('preuves_manquantes', {}, limite)).map(versManquante);
  }

  async verifier(): Promise<EtatDepot> {
    try {
      await this.client.lister(TABLE, {}, 1);
      return { nom: 'nocodb', role: 'preuves', ok: true };
    } catch (e) {
      return { nom: 'nocodb', role: 'preuves', ok: false, detail: (e as Error).message };
    }
  }
}
