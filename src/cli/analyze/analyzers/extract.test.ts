import { describe, it, expect } from 'vitest'
import { dialogOpener, extractControls, extractInlinePopovers, extractPageTitle, formOf } from './extract'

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

  it('keys an all-caps label by its words, not its letters', () => {
    expect(Object.keys(selectorsOf('<Button>CONNECT MORE REPOS</Button>'))).toEqual(['connectMoreReposButton'])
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
      ['Billing', 'link', '/settings/billing', 'role=link[name="Billing"]'],
      ['Team', 'link', '/team', 'role=link[name="Team"]'],
      ['Help', 'link', '/help', 'role=link[name="Help"]'],
      ['Projects', 'link', '/projects', 'role=link[name="Projects"]'],
    ])
  })
  it('falls back to the href for a link without a label', () => {
    const [c] = extractControls('<Link to="/billing?tab=1"><Icon name="card" /></Link>')
    expect(c).toMatchObject({ selector: 'a[href="/billing?tab=1"]', label: '/billing', role: 'link', to: '/billing' })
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
  it('reads history.push() and a bare push()', () => {
    const controls = extractControls(`
      <button onClick={() => history.push('/a')}>A</button>
      <button onClick={() => push('/b')}>B</button>`)
    expect(controls.map(c => c.to)).toEqual(['/a', '/b'])
  })
  it('ignores a template path', () => {
    const [c] = extractControls('<button onClick={() => navigate(`/users/${id}`)}>Open</button>')
    expect(c.to).toBeUndefined()
  })
  it('ignores push on something that is not a router', () => {
    const [c] = extractControls('<button onClick={() => items.push("/tmp")}>Add</button>')
    expect(c.to).toBeUndefined()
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
  it('marks a toggling updater', () => {
    const [c] = extractControls('<button onClick={() => setOpen(o => !o)}>Menu</button>')
    expect(c.reveals).toBe(true)
  })
  it('ignores a setter whose name only starts with Open', () => {
    const [c] = extractControls('<button onClick={() => setOpenedAt(true)}>Stamp</button>')
    expect(c.reveals).toBeUndefined()
  })
})

describe('fields', () => {
  const fieldsOf = (content: string) => extractControls(content).map(c => [c.label, c.selector])

  it('labels a field by aria-label over its <label>', () => {
    expect(fieldsOf('<label>Name <input aria-label="Rule name" /></label>')).toEqual([['Rule name', '[aria-label="Rule name"]']])
  })

  it('labels a field by the <label htmlFor> naming its id, found by that id', () => {
    expect(fieldsOf('<label htmlFor="limit">Limit</label><input id="limit" type="number" />')).toEqual([['Limit', '#limit']])
  })

  it('labels a component field by its label prop over its placeholder', () => {
    expect(fieldsOf('<TextField label="Email" placeholder="you@example.com" />')).toEqual([['Email', 'role=textbox[name="Email"]']])
  })

  it('labels a field by its placeholder when nothing else names it', () => {
    expect(fieldsOf('<textarea placeholder="Notes" onChange={e => setNotes(e.target.value)} />')).toEqual([['Notes', 'role=textbox[name="Notes"]']])
  })

  it('finds a field with no label by its name attribute', () => {
    expect(fieldsOf('<input name="city" />')).toEqual([['city', '[name="city"]']])
  })
})

describe('formOf', () => {
  it('needs fields and exactly one submit button', () => {
    const form = (content: string) => formOf(extractControls(content))
    expect(form('<form><input name="q" /><button>Search</button></form>')).toEqual({ submit: 'searchButton', fields: ['qInput'] })
    expect(form('<input name="q" /><button type="submit">Go</button><button type="submit">Save</button>')).toBeNull()
    expect(form('<button type="submit">Go</button>')).toBeNull()
  })

  it('includes radio, date, switch and custom select fields in forms', () => {
    const src = `
      <form>
        <input type="date" aria-label="Start date" />
        <input type="radio" aria-label="Monthly" />
        <Switch aria-label="Auto renew" />
        <Select label="Plan"><SelectItem value="pro">Pro</SelectItem></Select>
        <button type="submit">Save</button>
      </form>`
    expect(formOf(extractControls(src))).toEqual({
      submit: 'saveButton',
      fields: ['startDateInput', 'monthlyInput', 'autoRenewSwitch', 'planSelect'],
    })
  })
})

describe('UI library component packs', () => {
  it('extracts Radix/Shadcn dotted and compound components', () => {
    const controls = extractControls(`
      <DropdownMenu.Item>Duplicate</DropdownMenu.Item>
      <ContextMenu.Item>Archive</ContextMenu.Item>
      <Tabs.Trigger>Overview</Tabs.Trigger>
      <Dialog.Trigger>Invite</Dialog.Trigger>
      <SheetTrigger>Details</SheetTrigger>
      <PopoverTrigger>Filter</PopoverTrigger>
      <Switch aria-label="Alerts" />
      <label htmlFor="pro-radio">Pro</label><RadioGroupItem id="pro-radio" value="pro" />
      <Checkbox aria-label="Accept terms" />
    `)
    expect(controls.map(c => [c.label, c.role, c.reveals ?? false])).toEqual([
      ['Duplicate', 'menuitem', false],
      ['Archive', 'menuitem', false],
      ['Overview', 'tab', false],
      ['Invite', 'button', true],
      ['Details', 'button', true],
      ['Filter', 'button', true],
      ['Alerts', 'switch', false],
      ['Pro', 'radio', false],
      ['Accept terms', 'checkbox', false],
    ])
  })

  it('extracts MUI, AntD and Vue components', () => {
    const controls = extractControls(`
      <LoadingButton>Deploy</LoadingButton>
      <ListItemButton>Activity</ListItemButton>
      <Autocomplete label="Country" />
      <Radio aria-label="Standard" />
      <Menu.Item>Settings</Menu.Item>
      <DatePicker label="Due date" />
      <v-btn>Publish</v-btn>
      <v-tab>Logs</v-tab>
      <v-text-field label="Title" />
      <v-select label="Priority" />
      <v-switch label="Enabled" />
      <v-checkbox label="Notify" />
      <v-radio label="Daily" />
    `)
    expect(controls.map(c => [c.label, c.role])).toEqual([
      ['Deploy', 'button'],
      ['Activity', 'button'],
      ['Country', 'combobox'],
      ['Standard', 'radio'],
      ['Settings', 'menuitem'],
      ['Due date', 'textbox'],
      ['Publish', 'button'],
      ['Logs', 'tab'],
      ['Title', 'textbox'],
      ['Priority', 'combobox'],
      ['Enabled', 'switch'],
      ['Notify', 'checkbox'],
      ['Daily', 'radio'],
    ])
  })
})

describe('TypeScript generics in JSX & custom select options', () => {
  it('parses attributes and options on generic JSX tags', () => {
    const controls = extractControls(`
      <Select<PlanOption> label="Plan" required>
        <SelectItem value="free">Free</SelectItem>
        <SelectItem value="pro">Pro</SelectItem>
      </Select>
      <Select<Record<string, (v: Plan) => void>> label="Billing">
        <Select.Item value="monthly">Monthly</Select.Item>
        <Select.Item value="yearly">Yearly</Select.Item>
      </Select>
      <Button<ActionProps> onClick={save}>Save changes</Button>
    `)
    expect(controls).toEqual([
      {
        key: 'planSelect',
        selector: 'role=combobox[name="Plan"]',
        label: 'Plan',
        role: 'combobox',
        required: true,
        options: ['Free', 'Pro'],
      },
      {
        key: 'billingSelect',
        selector: 'role=combobox[name="Billing"]',
        label: 'Billing',
        role: 'combobox',
        options: ['Monthly', 'Yearly'],
      },
      {
        key: 'saveChangesButton',
        selector: 'role=button[name="Save changes"]',
        label: 'Save changes',
        role: 'button',
      },
    ])
  })

  it('extracts options from Radix SelectTrigger, AntD Select.Option and MUI MenuItem', () => {
    const radix = extractControls(`
      <Select>
        <SelectTrigger aria-label="Region"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="us">US East</SelectItem>
          <SelectItem value="eu">EU West</SelectItem>
        </SelectContent>
      </Select>
    `)
    expect(radix).toEqual([
      {
        key: 'regionSelectTrigger',
        selector: '[aria-label="Region"]',
        label: 'Region',
        role: 'combobox',
        options: ['US East', 'EU West'],
      },
    ])

    const antd = extractControls(`
      <Select label="Status">
        <Select.Option value="open">Open</Select.Option>
        <Select.Option value="closed">Closed</Select.Option>
      </Select>
    `)
    expect(antd[0].options).toEqual(['Open', 'Closed'])

    const mui = extractControls(`
      <Select label="Metric">
        <MenuItem value="cpu">CPU</MenuItem>
        <MenuItem value="mem">Memory</MenuItem>
      </Select>
    `)
    expect(mui).toEqual([
      {
        key: 'metricSelect',
        selector: 'role=combobox[name="Metric"]',
        label: 'Metric',
        role: 'combobox',
        options: ['CPU', 'Memory'],
      },
    ])
  })
})

describe('static array extraction', () => {
  it('extracts links from top-level const arrays rendered in .map()', () => {
    const src = `
      const NAV_ITEMS = [
        { label: 'Billing', to: '/settings/billing' },
        { label: 'Team', to: '/settings/team' },
      ]
      export function Nav() {
        return <nav>{NAV_ITEMS.map(item => <Link key={item.to} to={item.to}>{item.label}</Link>)}</nav>
      }
    `
    expect(extractControls(src)).toEqual([
      { key: 'billingLink', selector: 'role=link[name="Billing"]', label: 'Billing', role: 'link', to: '/settings/billing' },
      { key: 'teamLink', selector: 'role=link[name="Team"]', label: 'Team', role: 'link', to: '/settings/team' },
    ])
  })

  it('extracts tabs and Vue/Svelte static loops while ignoring non-UI arrays', () => {
    const src = `
      const TABS: readonly TabItem[] = [
        { label: 'General' },
        { label: 'Security' },
      ] as const
      const DATA = [{ label: 'Row 1', to: '/ignored' }]
      const VUE_LINKS = [{ label: 'Docs', to: '/docs' }]
      const SVELTE_LINKS = [{ label: 'Help', href: '/help' }]
      return (
        <div>
          {TABS.map(t => <TabsTrigger key={t.label}>{t.label}</TabsTrigger>)}
          {DATA.map(d => <div key={d.label}>{d.label}</div>)}
          <router-link v-for="item in VUE_LINKS" :to="item.to">{{ item.label }}</router-link>
          {#each SVELTE_LINKS as item}<a href={item.href}>{item.label}</a>{/each}
        </div>
      )
    `
    expect(extractControls(src).map(c => [c.label, c.role, c.to])).toEqual([
      ['General', 'tab', undefined],
      ['Security', 'tab', undefined],
      ['Docs', 'link', '/docs'],
      ['Help', 'link', '/help'],
    ])
  })
})

describe('dialogOpener and state/compound modals', () => {
  it('keeps existing useState boolean dialog detection working', () => {
    const src = `
      <Button onClick={() => setRuleOpen(true)}>Add rule</Button>
      {ruleOpen && <RuleDialog onClose={() => setRuleOpen(false)} />}
    `
    expect(dialogOpener(src, 'RuleDialog')).toBe('addRuleButton')
  })

  it('detects compound-component dialog triggers with and without asChild', () => {
    const plain = `
      <Dialog>
        <DialogTrigger>Add rule</DialogTrigger>
        <DialogContent><RuleDialog /></DialogContent>
      </Dialog>
    `
    expect(dialogOpener(plain, 'RuleDialog')).toBe('addRuleButton')

    const asChild = `
      <Dialog>
        <DialogTrigger asChild><Button>Add rule</Button></DialogTrigger>
        <DialogContent><RuleDialog /></DialogContent>
      </Dialog>
    `
    expect(dialogOpener(asChild, 'RuleDialog')).toBe('addRuleButton')
    expect(extractControls(asChild)).toEqual([
      { key: 'addRuleButton', selector: 'role=button[name="Add rule"]', label: 'Add rule', role: 'button', reveals: true },
    ])

    const dotted = `
      <Dialog.Root>
        <Dialog.Trigger>New rule</Dialog.Trigger>
        <Dialog.Content><RuleDialog /></Dialog.Content>
      </Dialog.Root>
    `
    expect(dialogOpener(dotted, 'RuleDialog')).toBe('newRuleButton')
  })

  it('detects store and URL-driven modal openers and marks reveals', () => {
    const storeGuard = `
      <Button onClick={() => openModal('invite')}>Invite member</Button>
      {modal === 'invite' && <InviteDialog />}
    `
    expect(dialogOpener(storeGuard, 'InviteDialog')).toBe('inviteMemberButton')
    expect(extractControls(storeGuard)[0].reveals).toBe(true)

    const storeProp = `
      <Button onClick={() => setActiveModal('rule')}>Create rule</Button>
      <RuleDialog open={activeModal === 'rule'} />
    `
    expect(dialogOpener(storeProp, 'RuleDialog')).toBe('createRuleButton')
    expect(extractControls(storeProp)[0].reveals).toBe(true)

    const urlModal = `
      <Button onClick={() => setSearchParams({ modal: 'invite' })}>Invite via link</Button>
      {searchParams.get('modal') === 'invite' && <InviteDialog />}
    `
    expect(dialogOpener(urlModal, 'InviteDialog')).toBe('inviteViaLinkButton')
    expect(extractControls(urlModal)[0].reveals).toBe(true)
  })
})

describe('loop and duplicate label protection', () => {
  it('drops ambiguous controls rendered inside .map(), v-for and {#each}', () => {
    const src = `
      <Button>Add row</Button>
      {rows.map(row => (
        <tr key={row.id}>
          <td>{row.name}</td>
          <td><button onClick={() => remove(row.id)}>Delete</button></td>
        </tr>
      ))}
      <tr v-for="row in rows"><td><button>Edit</button></td></tr>
      {#each rows as row}<button>Archive</button>{/each}
    `
    expect(extractControls(src).map(c => c.label)).toEqual(['Add row'])
  })

  it('drops duplicate (role, label) role selectors while keeping unique data-testid or #id controls', () => {
    const ambiguous = `
      <button onClick={editA}>Edit</button>
      <button onClick={editB}>Edit</button>
      <button onClick={save}>Save</button>
    `
    expect(extractControls(ambiguous).map(c => c.label)).toEqual(['Save'])

    const withTestIds = `
      <button data-testid="edit-profile">Edit</button>
      <button data-testid="edit-billing">Edit</button>
    `
    expect(extractControls(withTestIds).map(c => c.selector)).toEqual([
      '[data-testid="edit-profile"]',
      '[data-testid="edit-billing"]',
    ])

    const mixed = `
      <button id="edit-profile">Edit</button>
      <button onClick={editOther}>Edit</button>
    `
    expect(extractControls(mixed).map(c => c.selector)).toEqual(['#edit-profile'])

    const differentRoles = `
      <Link to="/billing">Billing</Link>
      <Tab>Billing</Tab>
    `
    expect(extractControls(differentRoles).map(c => [c.role, c.label])).toEqual([
      ['link', 'Billing'],
      ['tab', 'Billing'],
    ])
  })
})

describe('extractInlinePopovers', () => {
  it('extracts inline conditional dropdown controls including static array .map() items', () => {
    const src = `
      const THEME_OPTIONS = [
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
        { value: 'system', label: 'System' },
      ]
      export function Sidebar() {
        return (
          <aside>
            <Link to="/dashboard">Dashboard</Link>
            <button id="user-profile-button" onClick={() => setShowUserDropdown(!showUserDropdown)}>Profile</button>
            {showUserDropdown && (
              <div>
                <p>User's account (active)</p>
                {/* comment with stray ) paren */}
                {THEME_OPTIONS.map(o => <button key={o.value} role="radio">{o.label}</button>)}
                <button id="billing-button">Billing</button>
                <button id="logout-button">Logout</button>
              </div>
            )}
          </aside>
        )
      }
    `
    expect(extractInlinePopovers(src)).toEqual([
      {
        name: 'user_dropdown',
        opener: 'userProfileButton',
        controlKeys: ['billingButton', 'logoutButton', 'lightButton', 'darkButton', 'systemButton'],
      },
    ])
  })

  it('ignores non-UI conditionals, blocks without an opener, and empty backdrop blocks', () => {
    const src = `
      export function Panel() {
        return (
          <div>
            <button id="toggle-menu" onClick={() => setIsMenuOpen(prev => !prev)}>Menu</button>
            {session && (
              <div><button id="account-btn">Account</button></div>
            )}
            {isMenuOpen && (
              <div className="backdrop" onClick={() => setIsMenuOpen(false)} />
            )}
            {isMenuOpen && (
              <div>
                <button id="prefs-btn">Preferences</button>
              </div>
            )}
            {showDetails && (
              <div><button id="orphan-btn">Orphan</button></div>
            )}
          </div>
        )
      }
    `
    expect(extractInlinePopovers(src)).toEqual([
      {
        name: 'menu',
        opener: 'toggleMenu',
        controlKeys: ['prefsBtn'],
      },
    ])
  })
})
