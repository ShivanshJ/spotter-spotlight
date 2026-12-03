import { useState } from 'react'
import { Link } from 'react-router-dom'

export default function LeftNav() {
  const [ruleOpen, setRuleOpen] = useState(false)
  return (
    <aside>
      <Link to="/metrics">Metrics</Link>
      <Link to="/ultrawatch">Ultrawatch</Link>
      <button onClick={() => setRuleOpen(true)}>Add Rule</button>
      {ruleOpen && <div className="modal">New alert rule</div>}
    </aside>
  )
}
