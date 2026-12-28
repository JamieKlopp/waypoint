import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app'
import { ErrorBoundary } from './errorBoundary'
import { EmbedApp, embedRouteMatch } from './embed'
import { AvatarHoverLayer } from './avatarHover'
import { loadBrandingClient } from './brandingClient'
import { prepareNativeShell } from './nativeShell'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing root')
const embedBoardId = embedRouteMatch(location.pathname)
const embedToken = new URLSearchParams(location.search).get('token') ?? ''

// In the native apps the saved server address must be known before any request goes out.
void prepareNativeShell()
  .catch(() => undefined)
  .then(() => loadBrandingClient())
  .finally(() => {
    createRoot(root).render(
      <StrictMode>
        <ErrorBoundary>
        {embedBoardId ? <EmbedApp boardId={embedBoardId} token={embedToken} /> : <App />}
        <AvatarHoverLayer />
        </ErrorBoundary>
      </StrictMode>,
    )
  })
