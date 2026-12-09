import { useEffect, useState } from 'react';
import { BookOpen, Sparkles, Users, X } from 'lucide-react';
import {
  ATTRIBUTE_DESCRIPTORS,
  MissionaryProfile,
  MissionaryRpgState,
} from '../game/rpgState';

export type AreaBookTab = 'dupla' | 'amigos';

interface AreaBookModalProps {
  isOpen: boolean;
  rpgState: MissionaryRpgState;
  onClose: () => void;
}

function ElderAttributeCard({ profile }: { profile: MissionaryProfile }) {
  return (
    <section
      aria-label={`${profile.title} — ${profile.name}`}
      className="rounded-xl border border-white/12 bg-white/[0.03] p-4"
    >
      <div className="flex items-baseline justify-between gap-2 border-b border-white/10 pb-3">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#e8c678]">
            {profile.title} · {profile.roleLabel}
          </div>
          <h3 className="mt-0.5 font-display text-xl font-bold tracking-wide text-[#f4efe4] truncate">
            {profile.name}
          </h3>
        </div>
        <div className="text-right shrink-0">
          <span className="text-[11px] text-[#9fa8b7]">Escala</span>
          <div className="text-xs font-semibold tabular-nums text-[#e8c678]">1 – 10</div>
        </div>
      </div>

      <ul className="mt-3.5 space-y-2.5">
        {ATTRIBUTE_DESCRIPTORS.map(({ key, label, description }) => {
          const val = profile.attributes[key];
          const pct = Math.max(0, Math.min(100, (val / 10) * 100));
          return (
            <li key={key} title={description}>
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#e9e3d7]">{label}</span>
                <span className="font-semibold tabular-nums text-[#e8c678]">
                  {val} <span className="text-[#8e96a3]">/ 10</span>
                </span>
              </div>
              <div
                className="mt-1 h-1.5 w-full overflow-hidden rounded-sm bg-white/10"
                role="progressbar"
                aria-label={`${label} de ${profile.name}`}
                aria-valuenow={val}
                aria-valuemin={1}
                aria-valuemax={10}
              >
                <div
                  className="h-full bg-[#e8c678] transition-all duration-300"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function AreaBookModal({ isOpen, rpgState, onClose }: AreaBookModalProps) {
  const [activeTab, setActiveTab] = useState<AreaBookTab>('dupla');

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const spiritPct = Math.max(0, Math.min(100, rpgState.espirito));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#090c12]/72 backdrop-blur-xs p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Livro de Área"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#e8c678]/35 bg-[#10151d]/96 text-[#f4efe4] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#e8c678]">
              <BookOpen className="h-3.5 w-3.5" />
              <span>Pregar Meu Evangelho</span>
            </div>
            <h2 className="mt-1 font-display text-2xl sm:text-3xl font-bold tracking-wide text-[#f4efe4] leading-none">
              LIVRO DE ÁREA
            </h2>
          </div>

          <div className="flex items-center gap-4">
            {/* Espírito global indicator */}
            <div className="min-w-[148px] rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2">
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className="flex items-center gap-1.5 font-medium text-[#d8d2c5]">
                  <Sparkles className="h-3.5 w-3.5 text-[#e8c678]" />
                  <span>Espírito</span>
                </span>
                <span className="font-bold tabular-nums text-[#e8c678]">{spiritPct}%</span>
              </div>
              <div
                className="mt-1.5 h-1.5 w-full overflow-hidden rounded-sm bg-white/10"
                role="progressbar"
                aria-label="Nível do Espírito"
                aria-valuenow={spiritPct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full bg-[#e8c678] transition-all duration-300"
                  style={{ width: `${spiritPct}%` }}
                />
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar Livro de Área"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/15 bg-white/5 text-[#d8d2c5] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </header>

        {/* Tab Bar */}
        <nav
          aria-label="Seções do Livro de Área"
          className="flex items-center gap-2 border-b border-white/10 bg-[#0d1118]/70 px-5 py-2.5 sm:px-6"
        >
          <button
            type="button"
            onClick={() => setActiveTab('dupla')}
            aria-pressed={activeTab === 'dupla'}
            className={`flex min-h-[44px] items-center gap-2 rounded-lg border px-4 py-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
              activeTab === 'dupla'
                ? 'border-[#e8c678] bg-[#e8c678]/18 text-[#f8e7ba]'
                : 'border-white/10 bg-white/[0.03] text-[#b9b3a7] hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <Users className="h-4 w-4 text-[#e8c678]" />
            <span>Dupla</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('amigos')}
            aria-pressed={activeTab === 'amigos'}
            className={`flex min-h-[44px] items-center gap-2 rounded-lg border px-4 py-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
              activeTab === 'amigos'
                ? 'border-[#e8c678] bg-[#e8c678]/18 text-[#f8e7ba]'
                : 'border-white/10 bg-white/[0.03] text-[#b9b3a7] hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <BookOpen className="h-4 w-4 text-[#e8c678]" />
            <span>
              Amigos da Igreja{' '}
              <span className="tabular-nums text-[#e8c678]">
                ({rpgState.livroDeArea.length})
              </span>
            </span>
          </button>

          <span className="ml-auto hidden sm:inline text-[11px] text-[#959aa6]">
            Pressione TAB ou Esc para fechar
          </span>
        </nav>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          {activeTab === 'dupla' ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <ElderAttributeCard profile={rpgState.elder1} />
              <ElderAttributeCard profile={rpgState.elder2} />
            </div>
          ) : rpgState.livroDeArea.length === 0 ? (
            <div className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-white/15 bg-white/[0.02] px-6 py-10 text-center">
              <BookOpen className="h-8 w-8 text-[#e8c678]/80" />
              <p className="mt-3 text-base font-semibold text-[#f4efe4]">
                Nenhum contato ainda — ande pela rua para conhecer pessoas
              </p>
              <p className="mt-1.5 max-w-md text-xs text-[#a9a397]">
                Ao caminhar pelo bairro e conversar com os moradores nas portas das casas, seus amigos da Igreja aparecerão registrados aqui.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {rpgState.livroDeArea.map((contact) => (
                <article
                  key={contact.id}
                  className="rounded-xl border border-white/12 bg-white/[0.03] p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-[#f4efe4] truncate">
                        {contact.name}
                      </h3>
                      <p className="mt-0.5 text-xs text-[#a9a397] truncate">
                        {contact.address} ·{' '}
                        <span className="text-[#e8c678] font-medium">{contact.statusLabel}</span>
                      </p>
                      {contact.necessidadeDescoberta && (
                        <p className="mt-1 text-xs font-medium text-[#d8e7dc]">
                          Necessidade: {contact.necessidadeDescoberta}
                        </p>
                      )}
                    </div>
                    <span className="text-xs font-semibold tabular-nums text-[#e8c678] shrink-0">
                      {contact.bond}%
                    </span>
                  </div>
                  <p className="mt-2.5 text-xs leading-relaxed text-[#d3cdc0]">
                    {contact.notes}
                  </p>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
