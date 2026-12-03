import { useState, type FormEvent } from 'react'
import { api } from './api'

export default function RuleDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('')
  const [metric, setMetric] = useState('CPU')
  const [threshold, setThreshold] = useState('')
  if (!open) return null

  function submit(event: FormEvent) {
    event.preventDefault()
    api.createRule({ name, metric, threshold: Number(threshold) })
    onClose()
  }

  return (
    <div className="modal" role="dialog">
      <h2>New alert rule</h2>
      <form onSubmit={submit}>
        <label>Name <input value={name} onChange={e => setName(e.target.value)} required /></label>
        <label>
          Metric
          <select value={metric} onChange={e => setMetric(e.target.value)} required>
            <option>CPU</option>
            <option>Memory</option>
          </select>
        </label>
        <label>Threshold <input type="number" value={threshold} onChange={e => setThreshold(e.target.value)} required /></label>
        <button type="submit">Create rule</button>
      </form>
    </div>
  )
}
