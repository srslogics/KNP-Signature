"""Balance-only reads for modern, single-party PostgreSQL ledgers."""

from sqlalchemy import text

from app.finance import ACCOUNT_LEDGER, LEDGER_CUTOVER_DATE
from app.ledger_cutover import PENDING_PARTY_IDS


# A retail sale can contain multiple lines and an ice charge. Apply the bill's
# authoritative total and paid amount once. An unmatched payment or malformed
# posting requires the full ledger rules, never a guessed zero.
_TOTALS = text("""
WITH scoped AS (
    SELECT date, type, category, amount, source_ref,
           CASE WHEN source_ref LIKE 'retail-bill:%' OR source_ref LIKE 'retail-payment:%'
                THEN split_part(source_ref, ':', 2) END AS ref
    FROM transactions
    WHERE party_id = :party AND outlet_id = ANY(:outlets) AND date <= :as_of
), retail AS (
    SELECT ref, bool_or(source_ref LIKE 'retail-bill:%') AS has_sale
    FROM scoped WHERE ref IS NOT NULL GROUP BY ref
), bills AS (
    SELECT sum(b.total_amount - greatest(b.paid_amount, 0)) AS due,
           bool_or(NOT r.has_sale OR b.total_amount IS NULL) AS unsupported
    FROM retail r LEFT JOIN retail_bills b ON b.id = CASE
        WHEN r.ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN CAST(r.ref AS uuid) END
), other AS (
    SELECT bool_or(date < :cutover OR source_ref LIKE 'ledger-cutover:%'
                   OR type IS NULL OR type NOT IN ('SALE','PURCHASE','OPENING','PAYMENT','MORTALITY')
                   OR (type = 'PAYMENT' AND coalesce(category,'') NOT IN ('RECEIVED','PAID'))
                   OR (type = 'OPENING' AND coalesce(category,'') NOT IN ('RECEIVABLE','PAYABLE'))) AS unsupported,
           sum(CASE WHEN type = 'SALE' OR (type = 'OPENING' AND category = 'RECEIVABLE') THEN amount
                    WHEN type = 'PAYMENT' AND category = 'RECEIVED' THEN -amount END)
               FILTER (WHERE ref IS NULL) AS receivable,
           sum(CASE WHEN type = 'PURCHASE' OR (type = 'OPENING' AND category = 'PAYABLE') THEN amount
                    WHEN type = 'PAYMENT' AND category = 'PAID' THEN -amount END)
               FILTER (WHERE ref IS NULL) AS payable
    FROM scoped
)
SELECT coalesce(other.receivable, 0) + coalesce(bills.due, 0) AS receivable,
       coalesce(other.payable, 0) AS payable
FROM other CROSS JOIN bills
WHERE NOT coalesce(other.unsupported, false) AND NOT coalesce(bills.unsupported, false)
""")


def modern_totals(db, party_id, outlet_ids, as_of):
    if (not party_id or not outlet_ids or party_id in PENDING_PARTY_IDS
            or as_of < LEDGER_CUTOVER_DATE or db.get_bind().dialect.name != "postgresql"):
        return None
    row = db.execute(_TOTALS, dict(party=party_id, outlets=outlet_ids, as_of=as_of,
                                   cutover=LEDGER_CUTOVER_DATE)).first()
    if row is None:
        return None
    net = row.receivable - row.payable
    return dict(receivable=row.receivable, payable=row.payable, net=net,
                balance=net, ledger_mode=ACCOUNT_LEDGER)
