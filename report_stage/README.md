# Report Centre staging

Use this checkout on the codex/report-centre branch. The launcher refuses a checkout containing .env. Use the existing private local staging PostgreSQL cluster, Python environment and JS assets from Phase 0. The server pins the connection to the report_stage schema and binds only to 127.0.0.1 on port 18766. It has no AI component. It replaces payment, WhatsApp, print and external service destinations. Use synthetic fixtures only.

Install the additional packages into ~/.knp-reports/lib using the Phase 0 Python environment and requirements.txt plus requirements-report-test.txt. Keep ~/.knp-reports private with mode 700. Run ./report_stage/start. Use the demoowner or demostaff account from ~/.knp-reports/access.json. Select TEST • North and open Reports. Test Raj and Test Raju have distinct balances. The Hindi fixture is राजू.

Run these checks from this worktree with the server running.

    export PYTHONPATH="$HOME/.knp-reports/lib" PYTHON_DOTENV_DISABLED=1
    DATABASE_URL=sqlite:// ~/.knp-phase0/env/bin/python -m pytest -q -c /dev/null tests
    node --test tests/*.test.mjs
    ~/.knp-phase0/env/bin/python -m report_stage.check
    ~/.knp-phase0/env/bin/python -m report_stage.browser_check

The browser checks use a fresh Chrome profile and intercept external navigation. Device sharing requires an eligible browser, a saved phone number and recipient confirmation. The system records generation and handoff preparation only. It cannot verify who owns a number, which contact is selected in the OS share sheet or final delivery. Internal reports permit owner downloads. Exported files can subsequently be forwarded outside KNP. Bill and payment balances are reconstructed using ledger order and available postings. Editing historical entries may change a regenerated document.

Before any release review user assignments and explicitly map directory-only parties without transactions to outlets. The branch adds party_outlets and report_events tables. No production migration has been performed. History shows the latest 50 events per outlet selection. Stored entries persist until removed by a database administrator. Verify roles, physical printing, device handoff and host memory for large exports before any rollout. PDF and PNG layout uses bundled Noto fonts under the included OFL licenses.
