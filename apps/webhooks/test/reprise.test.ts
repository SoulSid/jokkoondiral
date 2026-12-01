// Coffre des preuves (M2), suite : reprise des pièces reçues avant le coffre (.json de la collecte C1 v0.1)
// et preuves manquantes (pieces_attendues comparé aux pièces reçues).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { deposer, empreinte } from '../src/preuves/coffre';
import { DepotPreuvesDisque } from '../src/preuves/depot-disque';
import { DepotPreuvesNocoDB } from '../src/preuves/depot-nocodb';
import { DepotPreuvesPostgres } from '../src/preuves/depot-postgres';
import { reprendre } from '../src/preuves/reprise';
import type { DepotPreuves } from '../src/preuves/types';
import { migrer } from '../src/stockage/migrations';
import { clientNocoDB } from '../src/stockage/nocodb';
import type { Requeteur } from '../src/stockage/postgres';
import { fauxServeurs } from './aides';

const INSTANCE = 'uuid:0b6f6c1e-1111-4111-8111-111111111111';
const DOSSIER = '0b6f6c1e-1111-4111-8111-111111111111';

/** Range une pièce comme le faisait recevoirPiece() avant le coffre : fichier + .json au format v0.1. */
function ancienne(racine: string, pieceId: string, contenu: string, sha256 = empreinte(Buffer.from(contenu))) {
  mkdirSync(join(racine, DOSSIER), { recursive: true });
  writeFileSync(join(racine, DOSSIER, `${pieceId}.jpg`), contenu);
  writeFileSync(join(racine, DOSSIER, `${pieceId}.jpg.json`), JSON.stringify({
    instance_id: INSTANCE, piece_id: pieceId, type: 'image/jpeg', taille: contenu.length, sha256,
    observateur_code: 'OBS-7K2Q9M', recue_le: '2026-11-20T08:15:00.000Z',
  }, null, 2));
}

async function basePreuves() {
  const db = new PGlite();
  await migrer(db as never);
  return db;
}

const DEPOTS: Array<[string, (racine: string) => Promise<{ depot: DepotPreuves; db?: PGlite }>]> = [
  ['disque', async (racine) => ({ depot: new DepotPreuvesDisque(racine) })],
  ['NocoDB', async () => ({ depot: new DepotPreuvesNocoDB(clientNocoDB({ NOCODB_API_URL: 'http://nocodb:8080/api/v1/db/data/v1/jk', NOCODB_API_TOKEN: 't' }, fauxServeurs().f)) })],
  ['PostgreSQL', async () => { const db = await basePreuves(); return { depot: new DepotPreuvesPostgres(db as unknown as Requeteur), db }; }],
];

for (const [nom, fabriquer] of DEPOTS) {
  test(`reprise (${nom}) : les .json de C1 entrent dans le dépôt, une seule fois, heure d'origine conservée`, async () => {
    const racine = mkdtempSync(join(tmpdir(), 'jk-reprise-'));
    const { depot, db } = await fabriquer(racine);
    ancienne(racine, 'a1111111-1111-4111-8111-111111111111', 'photo 1');
    ancienne(racine, 'a2222222-2222-4222-8222-222222222222', 'photo 2');

    const r = await reprendre(racine, depot);
    assert.deepEqual({ ...r }, { importees: 2, deja_presentes: 0, ecarts: [], erreurs: [] });
    const fiche = await depot.trouver('collect', 'a1111111-1111-4111-8111-111111111111');
    assert.equal(fiche?.sha256, empreinte(Buffer.from('photo 1')));
    assert.equal(fiche?.instance_id, INSTANCE);

    // Relancée : aucun doublon.
    assert.deepEqual({ ...(await reprendre(racine, depot)) }, { importees: 0, deja_presentes: 2, ecarts: [], erreurs: [] });

    // Une pièce reçue après la reprise passe par le coffre et n'est pas reprise une seconde fois.
    await deposer({ instance_id: INSTANCE, canal: 'collect', piece_id: 'a3333333-3333-4333-8333-333333333333', type_mime: 'image/jpeg', contenu: Buffer.from('photo 3') }, { racine, depot });
    assert.equal((await reprendre(racine, depot)).importees, 0);

    if (db) {
      const { rows } = await db.query<{ recue_le: Date }>("SELECT recue_le FROM evidences WHERE piece_id = 'a1111111-1111-4111-8111-111111111111'");
      assert.equal(new Date(rows[0].recue_le).toISOString(), '2026-11-20T08:15:00.000Z', 'heure de réception d\'origine');
      await db.close();
    }
  });

  test(`reprise (${nom}) : pièce altérée ou fiche illisible signalées, jamais importées`, async () => {
    const racine = mkdtempSync(join(tmpdir(), 'jk-reprise-'));
    const { depot, db } = await fabriquer(racine);
    ancienne(racine, 'b1111111-1111-4111-8111-111111111111', 'photo modifiée après réception', empreinte(Buffer.from('photo d\'origine')));
    writeFileSync(join(racine, DOSSIER, 'cassee.jpg.json'), '{ pas du json');

    const r = await reprendre(racine, depot);
    assert.equal(r.importees, 0);
    assert.equal(r.ecarts.length, 1);
    assert.equal(r.ecarts[0].chemin, `${DOSSIER}/b1111111-1111-4111-8111-111111111111.jpg`);
    assert.equal(r.ecarts[0].sha256_attendu, empreinte(Buffer.from('photo d\'origine')));
    assert.equal(r.erreurs.length, 1);
    assert.equal(await depot.trouver('collect', 'b1111111-1111-4111-8111-111111111111'), null);
    await db?.close();
  });
}

test('reprise : dossier des pièces absent → rien à reprendre', async () => {
  const racine = join(mkdtempSync(join(tmpdir(), 'jk-reprise-')), 'inexistant');
  assert.deepEqual({ ...(await reprendre(racine, new DepotPreuvesDisque(racine))) }, { importees: 0, deja_presentes: 0, ecarts: [], erreurs: [] });
});

test('preuves manquantes (PostgreSQL) : reçues comparées à pieces_attendues, pièces supprimées non comptées', async () => {
  const racine = mkdtempSync(join(tmpdir(), 'jk-manquantes-'));
  const db = await basePreuves();
  const depot = new DepotPreuvesPostgres(db as unknown as Requeteur);
  const signalement = async (instance: string, numero: string, attendues: number) =>
    db.query('INSERT INTO base_reports (title, source, status, instance_id, numero_suivi, pieces_attendues) VALUES ($1, $2, $3, $4, $5, $6)', ['Test', 'web', 'pending', instance, numero, attendues]);
  const piece = (instance: string, piece_id: string) =>
    deposer({ instance_id: instance, canal: 'collect', piece_id, type_mime: 'image/jpeg', contenu: Buffer.from(piece_id) }, { racine, depot });

  const A = 'uuid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const B = 'uuid:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const C = 'uuid:cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  await signalement(A, 'JK-AAAAAAAA', 3); // 1 reçue sur 3
  await signalement(B, 'JK-BBBBBBBB', 2); // complet
  await signalement(C, 'JK-CCCCCCCC', 0); // aucune pièce annoncée
  await piece(A, 'pa1');
  await piece(B, 'pb1');
  await piece(B, 'pb2');

  assert.deepEqual(await depot.manquantes(), [
    { instance_id: A, numero_suivi: 'JK-AAAAAAAA', pieces_attendues: 3, pieces_recues: 1, pieces_manquantes: 2 },
  ]);

  // Une preuve purgée ne compte plus comme reçue.
  await db.query("UPDATE evidences SET supprimee_le = now(), motif_suppression = 'test' WHERE piece_id = 'pb2'");
  assert.deepEqual((await depot.manquantes()).map((m) => [m.numero_suivi, m.pieces_manquantes]), [['JK-AAAAAAAA', 2], ['JK-BBBBBBBB', 1]]);
  await db.close();
});

test('preuves manquantes : lues dans la vue par NocoDB ; impossible avec le dépôt disque (Kobo)', async () => {
  const s = fauxServeurs();
  s.tables.preuves_manquantes.push({ instance_id: 'uuid:x', numero_suivi: 'JK-XXXXXXXX', pieces_attendues: '2', pieces_recues: '0', pieces_manquantes: '2' });
  const nocodb = new DepotPreuvesNocoDB(clientNocoDB({ NOCODB_API_URL: 'http://nocodb:8080/api/v1/db/data/v1/jk', NOCODB_API_TOKEN: 't' }, s.f));
  assert.deepEqual(await nocodb.manquantes(), [{ instance_id: 'uuid:x', numero_suivi: 'JK-XXXXXXXX', pieces_attendues: 2, pieces_recues: 0, pieces_manquantes: 2 }]);
  assert.equal(await new DepotPreuvesDisque(mkdtempSync(join(tmpdir(), 'jk-'))).manquantes(), null);
});
