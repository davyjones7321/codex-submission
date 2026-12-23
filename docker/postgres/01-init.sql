-- Local dev/test only: create least-privilege login roles before migrations run.
-- Migrations 002_api_runtime.sql and 004_owner_payments.sql use IF NOT EXISTS
-- and will attach exact table/function grants and RLS policies to these roles.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agent_store_api') THEN
        CREATE ROLE agent_store_api LOGIN PASSWORD 'agent_store_api' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agent_store_coordinator') THEN
        CREATE ROLE agent_store_coordinator LOGIN PASSWORD 'agent_store_coordinator' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agent_store_payments') THEN
        CREATE ROLE agent_store_payments LOGIN PASSWORD 'agent_store_payments' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
END $$;
