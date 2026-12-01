// Contrat du coffre des preuves (outil M2).
//
// Le coffre ne connaît que ces types : la fiche d'une pièce (Preuve) et l'endroit où elle
// est enregistrée (DepotPreuves). Trois implémentations, alignées sur la couche de stockage (ADR-0011) :
//   - nocodb   : table `evidences` via l'API NocoDB (défaut, comme les signalements) ;
//   - postgres : table `evidences` (infra/postgres/04-preuves.sql), fiche scellée ;
//   - disque   : fiches JSON sous PIECES_DIR (dépôt principal Kobo : les pièces restent sur notre serveur).
// Le fichier lui-même reste toujours sur le disque du serveur (PIECES_DIR).

import type { EtatDepot } from '../stockage/types';

/** Canal par lequel la pièce est arrivée. */
export type Canal = 'collect' | 'whatsapp' | 'sms' | 'telegram';

/** Nature de la pièce, déduite de son type MIME. */
export type Nature = 'photo' | 'audio' | 'video' | 'document';

/** Fiche d'une pièce reçue. Une fois enregistrée, aucun de ces champs ne change. */
export interface Preuve {
  /** Identifiant attribué par le serveur (UUID). */
  id: string;
  /** Signalement auquel la pièce est rattachée (instanceID, ex. « uuid:… »). */
  instance_id: string;
  canal: Canal;
  /** Identifiant de la pièce dans son canal (X-Piece-Id de la PWA, identifiant du média WhatsApp…). */
  piece_id: string;
  nature: Nature;
  type_mime: string;
  /** Taille en octets du fichier reçu. */
  taille: number;
  /** Empreinte SHA-256 du fichier tel que reçu (64 caractères hexadécimaux minuscules). */
  sha256: string;
  /** Chemin relatif à PIECES_DIR. Ne jamais l'exposer hors du serveur. */
  chemin: string;
  /** Pseudonyme de l'observateur (jamais son nom). */
  observateur_code?: string | null;
  /** Téléphone qui a envoyé la pièce. */
  appareil_id?: string | null;
  /** Heure de réception par le serveur, ISO 8601. */
  recue_le: string;
}

/** Ce qu'il faut pour reconnaître une pièce déjà reçue (renvoi après coupure du réseau). */
export type PreuveConnue = Pick<Preuve, 'id' | 'instance_id' | 'sha256'>;

/** Signalement auquel il manque des pièces (vue SQL preuves_manquantes). */
export interface PreuvesManquantes {
  instance_id: string;
  numero_suivi: string | null;
  pieces_attendues: number;
  pieces_recues: number;
  pieces_manquantes: number;
}

/** Résultat d'un enregistrement : nouvelle fiche, ou pièce déjà présente (aucune écriture). */
export type ResultatEnregistrement = 'ajoutee' | 'deja_presente';

export interface DepotPreuves {
  readonly nom: 'nocodb' | 'postgres' | 'disque';
  /** Retrouve une pièce par son canal et son identifiant ; null si elle n'a jamais été reçue. */
  trouver(canal: Canal, piece_id: string): Promise<PreuveConnue | null>;
  /** Enregistre la fiche. Ne remplace jamais une fiche existante. Lève une erreur si le dépôt est injoignable. */
  enregistrer(preuve: Preuve): Promise<ResultatEnregistrement>;
  /**
   * Signalements dont les pièces reçues sont moins nombreuses que pieces_attendues.
   * null si le dépôt ne connaît pas les signalements (dépôt disque, principal Kobo).
   */
  manquantes(limite?: number): Promise<PreuvesManquantes[] | null>;
  verifier(): Promise<EtatDepot>;
}
