import { AlertCircle, ArrowLeft, ArrowRight, FileCode2, Loader2, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import api, { getApiErrorMessage } from '../api/client.js';
import BrandLogo from '../components/BrandLogo.jsx';
import { getLanguageMeta } from '../utils/roomHelpers.js';

export default function JoinRoom() {
  const { shareToken } = useParams();
  const navigate = useNavigate();

  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');

    api
      .get(`/api/rooms/join/${encodeURIComponent(shareToken || '')}`)
      .then((res) => {
        if (cancelled) return;
        const data = res.data;
        setPreview(data);
        if (data.alreadyMember && data.roomId) {
          navigate(`/room/${data.roomId}`, { replace: true });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(getApiErrorMessage(err, 'This invite link is invalid or has been revoked.'));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [shareToken, navigate]);

  const handleJoin = async () => {
    setError('');
    setJoining(true);
    try {
      const res = await api.post(`/api/rooms/join/${encodeURIComponent(shareToken || '')}`);
      navigate(`/room/${res.data.roomId}`, { replace: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to join collaborative room.'));
      setJoining(false);
    }
  };

  const langMeta = getLanguageMeta(preview?.language);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-4 py-10 text-zinc-100">
      <div className="w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <BrandLogo />
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/85 p-6 shadow-2xl sm:p-8">
          {loading ? (
            <div className="flex flex-col items-center py-8 text-center">
              <Loader2 className="h-6 w-6 animate-spin text-cyan-400" />
              <p className="mt-3 text-sm text-zinc-400">Inspecting invite link...</p>
            </div>
          ) : error && !preview ? (
            <div className="text-center">
              <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full border border-rose-500/30 bg-rose-500/10 text-rose-400">
                <AlertCircle className="h-5 w-5" />
              </div>
              <h1 className="text-lg font-semibold text-zinc-100">Invite unavailable</h1>
              <p className="mt-1.5 text-sm text-zinc-400">{error}</p>
              <Link
                to="/"
                className="mt-6 inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-sm font-medium text-zinc-100 hover:bg-zinc-700"
              >
                <ArrowLeft className="h-4 w-4" />
                <span>Back to Dashboard</span>
              </Link>
            </div>
          ) : (
            <div>
              <div className="mb-4 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
                  Shared Invite
                </span>
                <span
                  className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${langMeta.badgeClass}`}
                >
                  {langMeta.label}
                </span>
              </div>

              <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
                {preview?.title}
              </h1>

              <div className="mt-4 space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3.5 text-xs text-zinc-300">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-zinc-400">
                    <FileCode2 className="h-4 w-4 text-zinc-500" />
                    File
                  </span>
                  <span className="font-mono text-zinc-200">{preview?.fileName}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-zinc-400">
                    <Users className="h-4 w-4 text-zinc-500" />
                    Collaborators
                  </span>
                  <span>
                    {preview?.memberCount} {preview?.memberCount === 1 ? 'member' : 'members'}
                  </span>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mt-4 flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                  <span>{error}</span>
                </div>
              )}

              <div className="mt-6 flex flex-col gap-2.5">
                {preview?.alreadyMember ? (
                  <Link
                    to={`/room/${preview.roomId}`}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-cyan-400"
                  >
                    <span>Open Editor</span>
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                ) : (
                  <button
                    type="button"
                    disabled={joining}
                    onClick={handleJoin}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-cyan-400 disabled:opacity-60"
                  >
                    {joining ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Joining room...</span>
                      </>
                    ) : (
                      <>
                        <span>Join &amp; Start Coding</span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                )}

                <Link
                  to="/"
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-2 text-xs font-medium text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back to Dashboard</span>
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
