import { useState } from 'react'
import { Link } from 'react-router-dom'
import RuleDialog from './RuleDialog'

export default function LeftNav() {
  const [ruleOpen, setRuleOpen] = useState(false)
  return (
    <aside>
      <Link to="/metrics">Metrics</Link>
      <Link to="/ultrawatch">Ultrawatch</Link>
      <button onClick={() => setRuleOpen(true)}>Add Rule</button>
      <RuleDialog open={ruleOpen} onClose={() => setRuleOpen(false)} />
    </aside>
  )
}
