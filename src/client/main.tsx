import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app'
import { EmbedApp, embedRouteMatch } from './embed'
import { AvatarHoverLayer } from './avatarHover'
import { loadBrandingClient } from './brandingClient'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing root')
const embedBoardId = embedRouteMatch(location.pathname)
const embedToken = new URLSearchParams(location.search).get('token') ?? ''

void loadBrandingClient().finally(() => {
  createRoot(root).render(
    <StrictMode>
      {embedBoardId ? <EmbedApp boardId={embedBoardId} token={embedToken} /> : <App />}
      <AvatarHoverLayer />
    </StrictMode>,
  )
})
