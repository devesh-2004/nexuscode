import { Link2 } from 'lucide-react';
import BrandLogo from './BrandLogo.jsx';

export default function AuthShell({ title, subtitle, redirectPath, children, footer }) {
  const isJoinRedirect = redirectPath.startsWith('/join/');

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-4 py-10 text-zinc-100">
      <div className="w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <BrandLogo />
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/80 p-6 shadow-2xl shadow-black/40 backdrop-blur-sm sm:p-8">
          {isJoinRedirect && (
            <div className="mb-5 flex items-center gap-2.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3.5 py-2.5 text-xs font-medium text-cyan-200">
              <Link2 className="h-4 w-4 shrink-0 text-cyan-400" />
              <span>Sign in to join your shared coding file</span>
            </div>
          )}

          <div className="mb-6">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-100">{title}</h1>
            <p className="mt-1 text-sm text-zinc-400">{subtitle}</p>
          </div>

          {children}
        </div>

        {footer && <div className="mt-5 text-center text-sm text-zinc-400">{footer}</div>}
      </div>
    </div>
  );
}
