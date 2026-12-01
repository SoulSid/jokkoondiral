-- =============================================================
-- Jokkoondiral – Preuves manquantes (outil M2)
-- =============================================================
-- Compare, pour chaque signalement, le nombre de pièces annoncées par
-- l'observateur (base_reports.pieces_attendues, collecte C1) au nombre de
-- preuves reçues et non supprimées (evidences). Une ligne par signalement
-- auquel il manque au moins une pièce : à afficher dans la file de
-- modération (M1) pour relancer l'observateur ou signaler une preuve perdue.
--
-- NocoDB : la vue apparaît comme une table en lecture seule après
-- synchronisation des métadonnées de la base.
-- Idempotent : peut être rejoué sur une base existante.
-- =============================================================

CREATE OR REPLACE VIEW preuves_manquantes AS
SELECT
    r.instance_id,
    r.numero_suivi,
    r.pieces_attendues,
    count(e.id)::int                        AS pieces_recues,
    (r.pieces_attendues - count(e.id))::int AS pieces_manquantes
FROM base_reports r
LEFT JOIN evidences e
       ON e.instance_id = r.instance_id
      AND e.supprimee_le IS NULL
WHERE r.instance_id IS NOT NULL
  AND r.pieces_attendues > 0
GROUP BY r.instance_id, r.numero_suivi, r.pieces_attendues
HAVING count(e.id) < r.pieces_attendues;

COMMENT ON VIEW preuves_manquantes IS 'M2 : signalements dont les pièces reçues sont moins nombreuses que les pièces annoncées (pieces_attendues)';
