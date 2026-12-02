from spotter_sdk.graph import Graph, GraphElement, Page, Surface, parse_graph
from spotter_sdk.lookup import (
    PageContext,
    find_by_selector,
    find_control_to,
    find_element,
    is_clickable,
    opened_surfaces,
    opener_located,
    selector_of,
    surfaces_on,
    title_of,
)
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))


def page(path: str) -> Page:
    return next((p for p in GRAPH.pages if p.path == path), Page(path=path))


def with_surfaces(surfaces: list[dict]) -> Graph:
    return GRAPH.model_copy(update={"surfaces": [Surface.model_validate(s) for s in surfaces]})


def ids(surfaces: list[Surface]) -> list[str]:
    return [s.id for s in surfaces]


def el(**fields) -> GraphElement:
    return GraphElement.model_validate(fields)


def test_title_of():
    assert title_of(Page(path="/x", title="Billing")) == "Billing"
    assert title_of(Page(path="/settings/display-options")) == "Display options"
    assert title_of(Page(path="/projects/:projectId")) == "Projects"
    assert title_of(Page(path="/")) == "Home"


def test_title_of_leaves_an_astral_first_character_alone():
    assert title_of(Page(path="/𐐨x")) == "𐐨x"
    assert title_of(Page(path="/éclair")) == "Éclair"


def test_selector_of():
    assert selector_of(el(id="a", label='Say "hi"', role="button")) == 'role=button[name="Say \\"hi\\""]'
    assert selector_of(el(id="a", label="X", selector="#x")) == "#x"
    assert selector_of(el(id="a", label="X")) is None
    assert selector_of(el(id="a", label="a\\b", role="button")) == 'role=button[name="a\\\\b"]'


def test_is_clickable():
    assert is_clickable(el(id="a", label="A", role="tab"))
    assert is_clickable(el(id="a", label="A", role="button", reveals=True))
    assert is_clickable(el(id="a", label="A", role="button", opens="menu"))
    assert is_clickable(el(id="a", label="A", role="menuitem", to="/x"))
    assert not is_clickable(el(id="a", label="Delete", role="button"))


def test_unopened_surfaces_everywhere_and_opened_ones_where_their_opener_is():
    assert ids(surfaces_on(PageContext(GRAPH, page("/projects")))) == ["app_shell", "account_menu"]
    no_shell = GRAPH.model_copy(update={"surfaces": [
        s.model_copy(update={"on": ["/settings"]}) if s.id == "app_shell" else s for s in GRAPH.surfaces
    ]})
    assert ids(surfaces_on(PageContext(no_shell, page("/projects")))) == []


def test_matches_on_patterns():
    scoped = with_surfaces([{"id": "s", "on": ["/settings/*"], "elements": []}])
    assert ids(surfaces_on(PageContext(scoped, page("/settings/billing")))) == ["s"]


def test_finds_elements_on_the_page_first_then_in_surfaces():
    located = find_element(PageContext(GRAPH, page("/settings/billing")), "change_plan")
    assert located.element == GRAPH.pages[1].elements[0]
    item = find_control_to(PageContext(GRAPH, page("/projects")), "/settings/billing")
    assert (item.element.id, item.surface.id) == ("billing_item", "account_menu")
    assert opener_located(PageContext(GRAPH, page("/projects")), "account_menu").element.id == "account"


def test_a_param_entry_does_not_match_a_sibling_page():
    scoped = with_surfaces([{"id": "s", "on": ["/projects/:projectId"], "elements": []}])
    assert ids(surfaces_on(PageContext(scoped, page("/projects/new"), "/projects/new"))) == []
    assert ids(surfaces_on(PageContext(scoped, page("/projects/:projectId")))) == ["s"]


def test_an_opener_does_not_pull_in_a_surface_with_on():
    g = with_surfaces([
        {"id": "shell", "elements": [{"id": "o", "label": "O", "role": "button", "opens": "menu"}]},
        {"id": "menu", "on": ["/settings"], "elements": []},
    ])
    assert ids(surfaces_on(PageContext(g, page("/projects")))) == ["shell"]


def test_uses_a_view_wide_opened_set():
    g = with_surfaces([{"id": "menu", "elements": []}]).model_copy(update={"pages": []})
    assert ids(surfaces_on(PageContext(g, Page(path="/x")))) == ["menu"]
    assert ids(surfaces_on(PageContext(g, Page(path="/x"), opened={"menu"}))) == []


def test_collects_every_opened_surface_id():
    assert opened_surfaces(GRAPH) == {"account_menu"}


def test_follows_surfaces_that_open_surfaces():
    g = with_surfaces([
        {"id": "a", "elements": [{"id": "oa", "label": "A", "role": "button", "opens": "b"}]},
        {"id": "b", "elements": [{"id": "ob", "label": "B", "role": "button", "opens": "c"}]},
        {"id": "c", "elements": []},
    ])
    assert ids(surfaces_on(PageContext(g, Page(path="/x")))) == ["a", "b", "c"]


def test_prefers_the_page_element_when_ids_collide():
    g = with_surfaces([{"id": "s", "elements": [{"id": "dup", "label": "Surface", "role": "button"}]}])
    p = Page.model_validate({"path": "/x", "elements": [{"id": "dup", "label": "Page", "role": "button"}]})
    assert find_element(PageContext(g, p), "dup").element.label == "Page"


def test_finds_a_control_by_its_selector_on_the_page_or_in_a_present_surface():
    add_rule = 'role=button[name="Add rule"]'
    alerts = PageContext(GRAPH, page("/alerts"))
    assert find_by_selector(alerts, add_rule).element.id == "add_rule_button"
    assert find_by_selector(alerts, 'role=button[name="Account"]').surface.id == "app_shell"
    assert find_by_selector(PageContext(GRAPH, page("/projects")), add_rule) is None


def test_finds_an_opener_with_the_surface_it_sits_in():
    g = with_surfaces([
        {"id": "shell", "elements": [{"id": "menu_button", "label": "Menu", "role": "button", "opens": "menu"}]},
        {"id": "menu", "elements": [{"id": "more", "label": "More", "role": "menuitem", "opens": "sub"}]},
        {"id": "sub", "elements": []},
    ])
    context = PageContext(g, Page(path="/x"))
    assert opener_located(context, "sub").surface.id == "menu"
    assert opener_located(context, "shell") is None


def test_skips_elements_with_no_selector_and_no_role():
    elements = [{"id": "bare", "label": "Bare"}, {"id": "ok", "label": "Ok", "role": "button"}]
    p = Page.model_validate({"path": "/x", "elements": elements})
    assert find_element(PageContext(GRAPH, p), "bare") is None
    assert find_element(PageContext(GRAPH, p), "ok").element.id == "ok"
    g = with_surfaces([
        {"id": "s", "elements": [
            {"id": "bare", "label": "Bare", "to": "/t", "opens": "m"},
            {"id": "m", "label": "M", "role": "link", "to": "/t"},
        ]},
        {"id": "m", "elements": []},
    ])
    context = PageContext(g, Page(path="/x"))
    assert find_control_to(context, "/t").element.id == "m"
    assert opener_located(context, "m") is None
