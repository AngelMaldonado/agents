// A render error shows here instead of a white page: in development its message and component stack, in
// production a short message with «Recargar». Around the whole app (main.tsx) and around an agent's panel
// (App.tsx), so a broken agent leaves the app's sidebar standing. `resetKey` clears it on navigation.
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

type Props = { children: ReactNode; resetKey?: unknown; label?: string };
type State = { error: Error | null; stack: string; key: unknown };

export class ErrorBoundary extends Component<Props, State> {
	state: State = { error: null, stack: '', key: this.props.resetKey };

	static getDerivedStateFromError(error: Error): Partial<State> {
		return { error };
	}

	static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
		return props.resetKey !== state.key ? { key: props.resetKey, error: null, stack: '' } : null;
	}

	componentDidCatch(error: Error, info: ErrorInfo) {
		console.error(error, info.componentStack);
		this.setState({ stack: info.componentStack ?? '' });
	}

	render() {
		const { error, stack } = this.state;
		if (!error) return this.props.children;
		return (
			<div role="alert" className="mx-auto grid max-w-3xl gap-3 p-6">
				<p className="font-semibold">{this.props.label ?? 'Algo falló al mostrar esta pantalla.'}</p>
				{import.meta.env.DEV ? (
					<pre className="max-h-[60vh] overflow-auto rounded-md border bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
						{error.message}
						{'\n'}
						{error.stack}
						{'\n\nComponentes:'}
						{stack}
					</pre>
				) : (
					<p className="text-sm text-muted-foreground">Recarga la página; si sigue pasando, avísanos.</p>
				)}
				<div>
					<Button size="sm" onClick={() => location.reload()}>
						Recargar
					</Button>
				</div>
			</div>
		);
	}
}
