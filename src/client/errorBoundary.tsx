import { Component, type ErrorInfo, type ReactNode } from 'react'
import { href } from './api'
import { WaypointLogotype } from './logotype'

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  failed: boolean
}

/**
 * Top-level React error boundary. If any screen throws while rendering, React would otherwise
 * unmount the whole tree and leave a blank white page. This shows a recovery screen instead.
 * The error itself is only written to the browser console, never rendered into the page.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { failed: false }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { failed: true }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('Woodstack hit an unexpected error while drawing the page.', error, info.componentStack)
  }

  private reload = () => {
    window.location.reload()
  }

  private backToBoards = () => {
    // Full navigation resets the failed React tree.
    window.location.assign(href(''))
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="gate error-boundary" role="alert">
        <WaypointLogotype variant="stacked" tone="light" className="gate-logotype" />
        <div className="gate-card error-boundary-card">
          <h1>Something went wrong</h1>
          <p>This page hit an unexpected error and could not be displayed. Your boards and cards are safe.</p>
          <div className="error-boundary-actions">
            <button type="button" className="primary" onClick={this.reload}>
              Reload page
            </button>
            <a
              className="ghost error-boundary-link"
              href={href("")}
              onClick={(event) => {
                event.preventDefault()
                this.backToBoards()
              }}
            >
              Back to boards
            </a>
          </div>
        </div>
      </div>
    )
  }
}
