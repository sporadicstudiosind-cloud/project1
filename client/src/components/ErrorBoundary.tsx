import { Component, type ReactNode } from 'react'

/** Contains a rendering crash to one panel (shows the error + a retry button) instead of blanking the whole app. */
export class ErrorBoundary extends Component<{ children: ReactNode; label?: string; resetKey?: unknown }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error) {
    console.error(`[${this.props.label ?? 'panel'}] crashed:`, error)
  }
  componentDidUpdate(prev: { resetKey?: unknown }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="form-error" role="alert" data-testid="panel-error" style={{ margin: 16 }}>
        <strong>{this.props.label ?? 'This panel'} hit an error.</strong> {this.state.error.message}{' '}
        <button type="button" className="btn small" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
      </div>
    )
  }
}
