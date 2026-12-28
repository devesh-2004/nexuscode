import { Code2 } from 'lucide-react';

export default function BrandLogo({ compact = false }) {
  return (
    <div className="flex items-center gap-2.5 select-none">
      <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-400 shadow-inner shadow-cyan-500/10">
        <Code2 className="h-4 w-4" />
      </div>
      {!compact && (
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tracking-tight text-zinc-100">
            CodeSync <span className="text-cyan-400">Live</span>
          </span>
        </div>
      )}
    </div>
  );
}
