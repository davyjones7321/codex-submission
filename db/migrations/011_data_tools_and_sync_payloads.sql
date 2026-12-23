BEGIN;

-- Encrypted sealed payload storage for synchronous HTTP tools (no upload ref).
-- Scoped by tenant RLS, purged after 24 hours by coordinator_purge_expired().
CREATE TABLE run_payloads (
    account_id uuid NOT NULL,
    run_id uuid NOT NULL,
    ciphertext bytea NOT NULL,
    purge_at timestamptz NOT NULL,
    PRIMARY KEY (account_id, run_id),
    FOREIGN KEY (account_id, run_id) REFERENCES runs (account_id, id) ON DELETE CASCADE
);
CREATE INDEX run_payloads_purge_at_idx ON run_payloads (purge_at, run_id);

ALTER TABLE run_payloads ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_payloads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON run_payloads
    USING (account_id = nullif(current_setting('agent_store.account_id', true), '')::uuid)
    WITH CHECK (account_id = nullif(current_setting('agent_store.account_id', true), '')::uuid);

GRANT SELECT, INSERT ON run_payloads TO agent_store_api;
GRANT SELECT ON run_payloads TO agent_store_coordinator;

-- Require an active sealed run_payloads row for open sync data tool runs.
CREATE OR REPLACE FUNCTION validate_run_execution() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    receipt runs%ROWTYPE;
    run_identifier uuid;
    input_purge_at timestamptz;
BEGIN
    IF TG_TABLE_NAME = 'runs' THEN
        run_identifier := NEW.id;
    ELSIF TG_TABLE_NAME = 'uploads' THEN
        run_identifier := CASE WHEN TG_OP = 'DELETE' THEN OLD.bound_run_id ELSE NEW.bound_run_id END;
    ELSE
        IF TG_OP = 'UPDATE' AND OLD.run_id IS DISTINCT FROM NEW.run_id THEN
            RAISE EXCEPTION 'run input and job bindings are immutable' USING ERRCODE = '23514';
        END IF;
        run_identifier := CASE WHEN TG_OP = 'DELETE' THEN OLD.run_id ELSE NEW.run_id END;
    END IF;
    IF run_identifier IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT * INTO STRICT receipt FROM runs WHERE id = run_identifier;
    SELECT purge_at INTO input_purge_at FROM run_inputs WHERE run_id = receipt.id AND account_id = receipt.account_id;
    IF input_purge_at IS NOT NULL AND (receipt.tool_id <> 'in.web.clean_read'
       OR input_purge_at > coalesce(receipt.settled_at, receipt.created_at) + interval '15 minutes') THEN
        RAISE EXCEPTION 'working input must belong to a web run and have a bounded purge deadline' USING ERRCODE = '23514';
    END IF;

    IF receipt.settled_at IS NULL THEN
        IF NOT EXISTS (SELECT 1 FROM jobs WHERE account_id = receipt.account_id AND run_id = receipt.id
                       AND kind = 'execute_run' AND done_at IS NULL) THEN
            RAISE EXCEPTION 'open run requires an unfinished execution job' USING ERRCODE = '23514';
        END IF;
        IF NOT (CASE
            WHEN receipt.tool_id = 'in.gst_invoice.extract' THEN EXISTS (SELECT 1 FROM uploads WHERE account_id = receipt.account_id
                AND key_id = receipt.key_id AND bound_run_id = receipt.id AND purged_at IS NULL)
            WHEN receipt.tool_id = 'in.web.clean_read' THEN coalesce(input_purge_at >= receipt.deadline_at, false)
            WHEN receipt.tool_id IN (
                'in.identity.validate', 'in.regulatory.updates', 'in.compliance.deadlines',
                'in.markets.rates', 'in.agri.mandi_prices'
            ) THEN EXISTS (
                SELECT 1 FROM run_payloads WHERE account_id = receipt.account_id
                    AND run_id = receipt.id AND purge_at >= receipt.deadline_at)
            ELSE false
        END) THEN
            RAISE EXCEPTION 'open run requires a bound working input' USING ERRCODE = '23514';
        END IF;
    ELSIF EXISTS (SELECT 1 FROM jobs WHERE account_id = receipt.account_id AND run_id = receipt.id AND done_at IS NULL) THEN
        RAISE EXCEPTION 'terminal run cannot have an unfinished execution job' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

-- Purge expired run_payloads alongside run_results and rate_windows.
CREATE OR REPLACE FUNCTION coordinator_purge_expired() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp SET lock_timeout = '100ms' AS $$
BEGIN
    DELETE FROM run_results WHERE run_id IN (
        SELECT run_id FROM run_results WHERE purge_at <= clock_timestamp()
        ORDER BY purge_at,run_id LIMIT 256 FOR UPDATE SKIP LOCKED
    );
    DELETE FROM run_payloads WHERE run_id IN (
        SELECT run_id FROM run_payloads WHERE purge_at <= clock_timestamp()
        ORDER BY purge_at,run_id LIMIT 256 FOR UPDATE SKIP LOCKED
    );
    DELETE FROM rate_windows WHERE ctid IN (
        SELECT ctid FROM rate_windows WHERE expires_at <= clock_timestamp()
        ORDER BY expires_at LIMIT 256 FOR UPDATE SKIP LOCKED
    );
END;
$$;

-- Generalise claim candidates to include all registered first-party tools.
CREATE OR REPLACE FUNCTION coordinator_candidates(p_mode text)
RETURNS TABLE (account_id uuid, key_id uuid, run_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    WITH wall AS MATERIALIZED (SELECT clock_timestamp() AS stamp)
    SELECT r.account_id, r.key_id, r.id
    FROM wall, runs r JOIN accounts a ON a.id = r.account_id
    JOIN api_keys k ON (k.account_id,k.id) = (r.account_id,r.key_id)
    JOIN jobs j ON (j.account_id,j.run_id) = (r.account_id,r.id) AND j.kind = 'execute_run'
    WHERE r.settled_at IS NULL AND j.done_at IS NULL AND (
        (p_mode = 'sweep' AND (r.deadline_at <= stamp OR a.status <> 'active' OR k.revoked_at IS NOT NULL))
        OR (p_mode = 'claim' AND r.tool_id IN (
                'in.gst_invoice.extract',
                'in.identity.validate',
                'in.regulatory.updates',
                'in.compliance.deadlines',
                'in.markets.rates',
                'in.agri.mandi_prices'
            )
            AND a.status = 'active' AND k.revoked_at IS NULL
            AND r.deadline_at > stamp AND j.ready_at <= stamp AND coalesce(j.lease_until <= stamp,true)
            AND j.attempt_count < 2 AND NOT EXISTS (
                SELECT 1 FROM run_attempts w WHERE (w.run_id,w.epoch) = (r.id,j.epoch)
                  AND w.dispatch_intent_at IS NOT NULL))
    )
    ORDER BY r.deadline_at,r.id LIMIT CASE WHEN p_mode = 'claim' THEN 256 END
$$;

-- Seed the five India data tools with admission_enabled = false.
-- Enable validate, regulatory, and deadlines behind deployment/admission flags;
-- rates and mandi remain disabled until explicitly approved.
INSERT INTO tool_versions (tool_id,version,description,unit,unit_price_paise,max_units,
    billing_rule,input_schema,output_schema,limits,pipeline_version,admission_enabled)
VALUES
(
    'in.identity.validate',1,
    'Structural validation for Indian GSTIN, PAN, and IFSC identifiers (no registry lookup; PAN has no public checksum)',
    'call',10,1,
    'Charge 10 paise per structural validation response; stale or upstream failure captures zero.',
    $c${"$schema":"http://json-schema.org/draft-07/schema#","$id":"urn:agent-store:v1:identity-validate-input","type":"object","additionalProperties":false,"properties":{"kind":{"enum":["gstin","pan","ifsc"]},"value":{"type":"string","minLength":1,"maxLength":40}},"required":["kind","value"]}$c$::jsonb,
    $c${"$schema":"http://json-schema.org/draft-07/schema#","$id":"urn:agent-store:v1:identity-validate-result","type":"object","additionalProperties":false,"properties":{"fetched_at":{"type":"string","format":"date-time","pattern":"Z$"},"stale":{"const":false},"source":{"type":"string","minLength":1,"maxLength":512},"verification_level":{"const":"structural"},"data":{"type":"object","additionalProperties":false,"properties":{"kind":{"enum":["gstin","pan","ifsc"]},"value":{"type":"string","minLength":1,"maxLength":40},"valid":{"type":"boolean"},"reason":{"type":"string","minLength":1,"maxLength":256},"checks":{"type":"object","maxProperties":20},"state_code":{"anyOf":[{"type":"string","maxLength":8},{"type":"null"}]},"state_name":{"anyOf":[{"type":"string","maxLength":64},{"type":"null"}]},"entity_type":{"anyOf":[{"type":"string","maxLength":64},{"type":"null"}]},"pan":{"anyOf":[{"type":"string","maxLength":16},{"type":"null"}]},"bank_code":{"anyOf":[{"type":"string","maxLength":16},{"type":"null"}]},"branch_code":{"anyOf":[{"type":"string","maxLength":16},{"type":"null"}]},"note":{"type":"string","minLength":1,"maxLength":512}},"required":["kind","value","valid","checks","note"]}},"required":["fetched_at","stale","source","verification_level","data"]}$c$::jsonb,
    $c${"upload_required":false,"zero_charge_outcomes":["needs_review","unsupported","blocked","no_content","failed","cancelled","timed_out"],"result_ttl_seconds":86400}$c$::jsonb,
    'data-worker-v1',false
),
(
    'in.regulatory.updates',1,
    'Recent Indian RBI and SEBI regulatory circulars and updates with freshness metadata',
    'call',50,1,
    'Charge 50 paise per fresh response (<=9h old); stale or upstream failure captures zero.',
    $c${"$schema":"http://json-schema.org/draft-07/schema#","$id":"urn:agent-store:v1:regulatory-updates-input","type":"object","additionalProperties":false,"properties":{"source":{"type":"string","minLength":1,"maxLength":32},"kind":{"type":"string","minLength":1,"maxLength":32},"q":{"type":"string","minLength":1,"maxLength":256},"days":{"type":"integer","minimum":1,"maximum":90},"limit":{"type":"integer","minimum":1,"maximum":50}},"required":[]}$c$::jsonb,
    $c${"$schema":"http://json-schema.org/draft-07/schema#","$id":"urn:agent-store:v1:regulatory-updates-result","type":"object","additionalProperties":false,"properties":{"fetched_at":{"type":"string","format":"date-time","pattern":"Z$"},"stale":{"const":false},"source":{"type":"string","minLength":1,"maxLength":512},"verification_level":{"enum":["structural","registry"]},"data":{"type":"object","additionalProperties":false,"properties":{"count":{"type":"integer","minimum":0,"maximum":50},"window_days":{"type":"integer","minimum":1,"maximum":90},"max_age_hours":{"type":"integer","minimum":1,"maximum":24},"items":{"type":"array","maxItems":50}},"required":["count","window_days","max_age_hours","items"]}},"required":["fetched_at","stale","source","verification_level","data"]}$c$::jsonb,
    $c${"upload_required":false,"zero_charge_outcomes":["needs_review","unsupported","blocked","no_content","failed","cancelled","timed_out"],"result_ttl_seconds":86400}$c$::jsonb,
    'data-worker-v1',false
),
(
    'in.compliance.deadlines',1,
    'Standard statutory Indian GST and Income-tax compliance deadlines and fiscal-year lookups',
    'call',25,1,
    'Charge 25 paise per calendar response; upstream failure captures zero.',
    $c${"$schema":"http://json-schema.org/draft-07/schema#","$id":"urn:agent-store:v1:compliance-deadlines-input","type":"object","additionalProperties":false,"properties":{"month":{"type":"string","pattern":"^[0-9]{4}-(?:0[1-9]|1[0-2])$"},"category":{"type":"string","minLength":1,"maxLength":64},"date":{"type":"string","pattern":"^[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])$"}},"required":[]}$c$::jsonb,
    $c${"$schema":"http://json-schema.org/draft-07/schema#","$id":"urn:agent-store:v1:compliance-deadlines-result","type":"object","additionalProperties":false,"properties":{"fetched_at":{"type":"string","format":"date-time","pattern":"Z$"},"stale":{"const":false},"source":{"type":"string","minLength":1,"maxLength":512},"verification_level":{"const":"structural"},"data":{"type":"object","additionalProperties":false,"properties":{"month":{"type":"string"},"count":{"type":"integer"},"deadlines":{"type":"array"},"fiscal_year":{"type":"object"},"extensions_applied":{"type":"boolean"}},"required":["extensions_applied"]}},"required":["fetched_at","stale","source","verification_level","data"]}$c$::jsonb,
    $c${"upload_required":false,"zero_charge_outcomes":["needs_review","unsupported","blocked","no_content","failed","cancelled","timed_out"],"result_ttl_seconds":86400}$c$::jsonb,
    'data-worker-v1',false
),
(
    'in.markets.rates',1,
    'RBI policy rates and indicative ECB reference FX rates with freshness metadata',
    'call',10,1,
    'Charge 10 paise per fresh response (<=9h old); stale or upstream failure captures zero.',
    $c${"$schema":"http://json-schema.org/draft-07/schema#","$id":"urn:agent-store:v1:markets-rates-input","type":"object","additionalProperties":false,"properties":{},"required":[]}$c$::jsonb,
    $c${"$schema":"http://json-schema.org/draft-07/schema#","$id":"urn:agent-store:v1:markets-rates-result","type":"object","additionalProperties":false,"properties":{"fetched_at":{"type":"string","format":"date-time","pattern":"Z$"},"stale":{"const":false},"source":{"type":"string","minLength":1,"maxLength":512},"verification_level":{"enum":["structural","registry"]},"data":{"type":"object","additionalProperties":false,"properties":{"rbi_policy_rates":{"type":"object"},"fx":{"anyOf":[{"type":"object"},{"type":"null"}]},"max_age_hours":{"type":"integer","minimum":1,"maximum":24}},"required":["rbi_policy_rates","fx","max_age_hours"]}},"required":["fetched_at","stale","source","verification_level","data"]}$c$::jsonb,
    $c${"upload_required":false,"zero_charge_outcomes":["needs_review","unsupported","blocked","no_content","failed","cancelled","timed_out"],"result_ttl_seconds":86400}$c$::jsonb,
    'data-worker-v1',false
),
(
    'in.agri.mandi_prices',1,
    'Indian agricultural mandi prices by state with freshness metadata',
    'call',25,1,
    'Charge 25 paise per fresh response (<=36h old); stale or upstream failure captures zero.',
    $c${"$schema":"http://json-schema.org/draft-07/schema#","$id":"urn:agent-store:v1:agri-mandi-prices-input","type":"object","additionalProperties":false,"properties":{"state":{"type":"string","minLength":1,"maxLength":64},"commodity":{"type":"string","minLength":1,"maxLength":64},"district":{"type":"string","minLength":1,"maxLength":64},"market":{"type":"string","minLength":1,"maxLength":64},"limit":{"type":"integer","minimum":1,"maximum":50}},"required":["state"]}$c$::jsonb,
    $c${"$schema":"http://json-schema.org/draft-07/schema#","$id":"urn:agent-store:v1:agri-mandi-prices-result","type":"object","additionalProperties":false,"properties":{"fetched_at":{"type":"string","format":"date-time","pattern":"Z$"},"stale":{"const":false},"source":{"type":"string","minLength":1,"maxLength":512},"verification_level":{"enum":["structural","registry"]},"data":{"type":"object","additionalProperties":false,"properties":{"state":{"type":"string","minLength":1,"maxLength":64},"matched":{"type":"integer","minimum":0},"returned":{"type":"integer","minimum":0,"maximum":50},"latest_arrival_date":{"anyOf":[{"type":"string"},{"type":"null"}]},"unit":{"type":"string"},"max_age_hours":{"type":"integer","minimum":1,"maximum":72},"records":{"type":"array","maxItems":50}},"required":["state","matched","returned","latest_arrival_date","unit","max_age_hours","records"]}},"required":["fetched_at","stale","source","verification_level","data"]}$c$::jsonb,
    $c${"upload_required":false,"zero_charge_outcomes":["needs_review","unsupported","blocked","no_content","failed","cancelled","timed_out"],"result_ttl_seconds":86400}$c$::jsonb,
    'data-worker-v1',false
);

COMMIT;
