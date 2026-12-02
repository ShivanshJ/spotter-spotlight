import { describe, it, expect } from 'vitest'
import { extractControls, extractPageTitle } from './extract'

describe('extractControls selectors', () => {
  const selectorsOf = (content: string) => Object.fromEntries(extractControls(content).map(c => [c.key, c.selector]))

  it('extracts data-testid selectors', () => {
    expect(selectorsOf(`<button data-testid="dark-mode-toggle">Toggle</button>`)).toEqual({
      darkModeToggle: '[data-testid="dark-mode-toggle"]',
    })
  })

  it('extracts aria-label selectors', () => {
    expect(selectorsOf(`<button aria-label="Close menu">X</button>`)).toEqual({
      closeMenu: '[aria-label="Close menu"]',
    })
  })

  it('returns nothing when no control is found', () => {
    expect(selectorsOf('<div>no selectors</div>')).toEqual({})
  })

  it('deduplicates when same key appears twice', () => {
    expect(Object.keys(selectorsOf(`<a data-testid="submit-btn"></a><b data-testid="submit-btn"></b>`))).toHaveLength(1)
  })
})

describe('extractPageTitle', () => {
  it('extracts title from Next.js metadata export', () => {
    const content = `export const metadata = { title: 'Appearance Settings' }`
    expect(extractPageTitle(content)).toBe('Appearance Settings')
  })

  it('extracts title from HTML title tag', () => {
    const content = `<title>Billing Page</title>`
    expect(extractPageTitle(content)).toBe('Billing Page')
  })

  it('returns undefined when no title found', () => {
    expect(extractPageTitle('<div>no title</div>')).toBeUndefined()
  })
})

describe('extractControls', () => {
  const page = `
    const [a, setA] = useState<string>('')
    return (<div>
      <Button variant="primary" onClick={() => setOpen(x => !x)}>Upgrade plan</Button>
      <button aria-label={"Close"} onClick={() => a > b}>X</button>
      <IconButton><TrashIcon /> Delete rule</IconButton>
      <Button>{t('save')}</Button>
      <Button>Save {count} items</Button>
      <button data-testid="dark-mode-toggle">Dark Mode</button>
      <DropdownMenuItem onSelect={() => go()}>Rename</DropdownMenuItem>
      <Tab value="a">Members</Tab>
      <p>Just text</p>
    </div>)`

  it('targets buttons, menu items and tabs by visible text when they have no test id', () => {
    const selectors = Object.fromEntries(extractControls(page).map(c => [c.key, c.selector]))
    expect(selectors).toEqual({
      upgradePlanButton: 'role=button[name="Upgrade plan"]',
      close: '[aria-label="Close"]',
      deleteRuleButton: 'role=button[name="Delete rule"]',
      darkModeToggle: '[data-testid="dark-mode-toggle"]',
      renameMenuitem: 'role=menuitem[name="Rename"]',
      membersTab: 'role=tab[name="Members"]',
    })
  })

  it('labels each control with what the user sees', () => {
    const labels = extractControls(page).map(c => c.label)
    expect(labels).toContain('Upgrade plan')
    expect(labels).toContain('Close')
  })
})

describe('extractControls with translations', () => {
  const strings: Record<string, string> = {
    'billing.changePlan': 'Change plan',
    'billing.cancel': 'Cancel subscription',
    'common.save': 'Save',
    'nav.openMenu': 'Open menu',
    invoice: 'Download invoice',
    greeting: 'Hello {{name}}',
  }
  const translate = (key: string) => strings[key]

  it('resolves t() calls in button text and aria-label', () => {
    const src = `
      <Button onClick={upgrade}>{t('billing.changePlan')}</Button>
      <button aria-label={t("nav.openMenu")}><MenuIcon /></button>
      <Button><PlusIcon /> {i18n.t('common.save', { ns: 'x' })}</Button>
    `
    expect(extractControls(src, translate)).toEqual([
      { key: 'changePlanButton', selector: 'role=button[name="Change plan"]', label: 'Change plan', role: 'button' },
      { key: 'openMenu', selector: '[aria-label="Open menu"]', label: 'Open menu', role: 'button' },
      { key: 'saveButton', selector: 'role=button[name="Save"]', label: 'Save', role: 'button' },
    ])
  })

  it('resolves FormattedMessage, Trans, formatMessage and Vue $t', () => {
    const src = `
      <button><FormattedMessage id="billing.cancel" defaultMessage="Cancel" /></button>
      <MenuItem><Trans i18nKey="invoice">Download invoice</Trans></MenuItem>
      <Tab>{intl.formatMessage({ id: 'common.save' })}</Tab>
      <button :aria-label="$t('nav.openMenu')">{{ $t('billing.changePlan') }}</button>
    `
    expect(extractControls(src, translate).map(c => c.selector)).toEqual([
      'role=button[name="Cancel subscription"]',
      'role=menuitem[name="Download invoice"]',
      'role=tab[name="Save"]',
      '[aria-label="Open menu"]',
    ])
  })

  it('skips keys it cannot resolve and strings with placeholders', () => {
    const src = `<Button>{t('missing.key')}</Button><Button>{t('greeting', { name })}</Button>`
    expect(extractControls(src, translate)).toEqual([])
    expect(extractControls(`<button :aria-label="$t('nav.openMenu')">x</button>`)).toEqual([
      { key: 'xButton', selector: 'role=button[name="x"]', label: 'x', role: 'button' },
    ])
  })
})

describe('links', () => {
  it('turns router links and anchors with a static path into link controls with to', () => {
    const controls = extractControls(`
      <Link to="/settings/billing">Billing</Link>
      <NavLink to={'/team'}>Team</NavLink>
      <a href="/help?x=1">Help</a>
      <router-link to="/projects">Projects</router-link>
      <a href="https://x.com">External</a>
      <a href="//x.com">Protocol relative</a>
      <Link to={path}>Dynamic</Link>`)
    expect(controls.map(c => [c.label, c.role, c.to, c.selector])).toEqual([
      ['Billing', 'link', '/settings/billing', 'a[href="/settings/billing"]'],
      ['Team', 'link', '/team', 'a[href="/team"]'],
      ['Help', 'link', '/help', 'a[href="/help?x=1"]'],
      ['Projects', 'link', '/projects', 'a[href="/projects"]'],
    ])
  })
  it('keeps a test id selector and adds to', () => {
    const [c] = extractControls('<Link to="/a" data-testid="go-a">A</Link>')
    expect(c).toMatchObject({ selector: '[data-testid="go-a"]', to: '/a', role: 'link' })
  })
  it('reads navigate() and router.push() in onClick', () => {
    const controls = extractControls(`
      <button onClick={() => navigate('/billing')}>Upgrade</button>
      <Button onClick={() => router.push("/team")}>Team</Button>`)
    expect(controls.map(c => c.to)).toEqual(['/billing', '/team'])
  })
})

describe('reveals', () => {
  it('marks dialog and menu triggers and open-state setters', () => {
    const controls = extractControls(`
      <DialogTrigger>Invite</DialogTrigger>
      <DropdownMenuTrigger aria-label="Account" />
      <button onClick={() => setInviteOpen(true)}>Add member</button>
      <button onClick={() => setShowFilters(!showFilters)}>Filters</button>
      <button onClick={save}>Save</button>`)
    expect(controls.map(c => [c.label, c.reveals ?? false])).toEqual([
      ['Invite', true], ['Account', true], ['Add member', true], ['Filters', true], ['Save', false],
    ])
  })
})
