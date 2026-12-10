SET search_path TO app,public;

CREATE TABLE click_settlement_evidence (
  service_id text NOT NULL,
  reference text NOT NULL,
  batch_reference text NOT NULL,
  payment_document_id text NOT NULL,
  movement text NOT NULL CHECK(movement IN ('payout','refund')),
  beneficiary text NOT NULL CHECK(beneficiary IN ('juro','lawyer')),
  counterparty_id integer CHECK(counterparty_id > 0),
  currency text NOT NULL CHECK(currency='UZS'),
  gross_minor bigint NOT NULL CHECK(gross_minor > 0),
  fee_minor bigint NOT NULL,
  net_minor bigint NOT NULL CHECK(net_minor >= 0),
  occurred_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'review' CHECK(status IN ('review','matched')),
  review_reason text,
  payment_id text REFERENCES payments(id) ON DELETE RESTRICT,
  recorded_by text NOT NULL REFERENCES user_profiles(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(service_id,reference),
  CHECK(gross_minor=net_minor+fee_minor),
  CHECK(status<>'matched' OR payment_id IS NOT NULL)
);

CREATE UNIQUE INDEX click_settlement_matched_share
  ON click_settlement_evidence(payment_id,movement,beneficiary) WHERE status='matched';
CREATE INDEX click_settlement_batch ON click_settlement_evidence(service_id,batch_reference);

CREATE TABLE click_fiscal_documents (
  payment_id text NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK(kind IN ('sale','refund')),
  seller text NOT NULL CHECK(seller IN ('juro','lawyer','combined')),
  service_id text,
  provider_document_id text,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','submitting','submitted','review','available')),
  receipt_url text,
  payload_sha256 text,
  evidence_reference text,
  reviewed_by text REFERENCES user_profiles(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(payment_id,kind,seller),
  UNIQUE(service_id,provider_document_id,kind),
  CHECK(status<>'available' OR (receipt_url IS NOT NULL AND provider_document_id IS NOT NULL))
);
