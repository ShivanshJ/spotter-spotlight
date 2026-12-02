import subprocess
import sys

import spotter_sdk

EXPORTS = {
    "create_spotter_proxy",
    "RouteFilter",
    "load_graph",
    "parse_graph",
    "Graph",
    "Page",
    "AgentQuery",
    "SpotterEvent",
    "AnalyticsHandler",
    "LLMConfig",
    "ndjson_logger",
}


def test_public_exports():
    assert set(spotter_sdk.__all__) == EXPORTS
    assert all(hasattr(spotter_sdk, name) for name in EXPORTS)


def test_agent_query_reads_camel_case_and_defaults_history_and_actions():
    query = spotter_sdk.AgentQuery.model_validate({"query": "q", "url": "https://app.com", "sessionToken": "t"})
    assert (query.session_token, query.history, query.actions) == ("t", [], [])


def test_importing_the_package_does_not_require_fastapi():
    code = "import sys; sys.modules['fastapi'] = None; import spotter_sdk"
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
