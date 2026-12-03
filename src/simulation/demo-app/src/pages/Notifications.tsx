import Layout from '../Layout'
import { api } from '../api'

export default function Notifications() {
  return (
    <Layout>
      <h1>Notifications</h1>
      <button onClick={() => api.markAllRead()}>Mark all as read</button>
    </Layout>
  )
}
