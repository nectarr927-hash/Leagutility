import { useMemo, useState } from 'react';
import { ExternalLink, Layers, Plus, Search, Trash2 } from 'lucide-react';
import type { SavedBuild } from '../types';
import {
  formatGold,
  getItemName,
  sumItemGold,
  useItemCatalog,
} from '../utils/itemCatalog';
import { BuildBuilderModal, BuildViewerModal, getSafeBuildUrl } from './BuildModals';
import { ChampionIcon, ItemIcon } from './ChampionIcon';

interface BuildsViewProps {
  savedBuilds: SavedBuild[];
  onSaveBuild: (build: SavedBuild) => void;
  onDeleteBuild: (id: number) => void;
}

export function BuildsView({
  savedBuilds,
  onSaveBuild,
  onDeleteBuild,
}: BuildsViewProps) {
  const { items: itemCatalog, loading: catalogLoading } = useItemCatalog();
  const [buildFilter, setBuildFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewingBuild, setViewingBuild] = useState<SavedBuild | null>(null);
  const [editingBuild, setEditingBuild] = useState<SavedBuild | null | 'new'>(null);

  const buildFilterOptions = useMemo(() => {
    const champs = Array.from(new Set(savedBuilds.map((b) => b.champ)));
    return ['all', ...champs];
  }, [savedBuilds]);

  const visibleBuilds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return savedBuilds.filter((b) => {
      if (buildFilter !== 'all' && b.champ !== buildFilter) return false;
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.champ.toLowerCase().includes(q) ||
        (b.runesNote ?? '').toLowerCase().includes(q)
      );
    });
  }, [savedBuilds, buildFilter, searchQuery]);

  return (
    <div className="flex-1 flex flex-col min-w-0">
      <header className="px-6 py-4 border-b border-outline-variant/45 bg-surface flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <Layers className="w-5 h-5 text-on-surface-variant" aria-hidden="true" />
          <div className="flex items-baseline gap-2.5">
            <h1 className="font-headline text-[24px] leading-[30px] tracking-tight font-bold text-on-surface">
              Builds
            </h1>
            <span className="font-mono text-[12px] text-on-surface-variant tabular-nums">
              {savedBuilds.length} saved
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setEditingBuild('new')}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[13px] font-semibold cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>New Build</span>
        </button>
      </header>

      <main className="flex-1 px-6 py-6 pb-20 flex flex-col gap-5 max-w-[1440px] w-full">
        {savedBuilds.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            {buildFilterOptions.length > 1 ? (
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="group"
                aria-label="Filter saved builds by champion"
              >
                {buildFilterOptions.map((champ) => (
                  <button
                    key={champ}
                    type="button"
                    onClick={() => setBuildFilter(champ)}
                    className={`px-2.5 py-1 rounded-md font-mono text-[12px] border transition-colors cursor-pointer ${
                      buildFilter === champ
                        ? 'bg-surface-container-high text-on-surface border-primary font-medium'
                        : 'bg-surface-container-lowest text-on-surface-variant border-outline-variant/45 hover:text-on-surface'
                    }`}
                  >
                    {champ === 'all' ? 'All Champions' : champ}
                  </button>
                ))}
              </div>
            ) : (
              <div />
            )}

            <div className="relative w-full sm:w-64">
              <Search
                className="w-3.5 h-3.5 text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search builds or champions…"
                aria-label="Search saved builds"
                className="w-full pl-8 pr-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant/45 text-[12px] text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:outline-none"
              />
            </div>
          </div>
        )}

        {savedBuilds.length === 0 ? (
          <section className="rounded-xl bg-surface-container-lowest border border-outline-variant/45 p-12 text-center flex flex-col items-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-surface-container-low border border-outline-variant/45 flex items-center justify-center">
              <Layers className="w-5 h-5 text-on-surface-variant" aria-hidden="true" />
            </div>
            <h2 className="font-headline text-[16px] font-semibold text-on-surface">
              No saved builds yet
            </h2>
            <p className="text-[13px] text-on-surface-variant max-w-md">
              Create reusable champion builds with starting items, core paths, situational options, runes, and gold totals.
            </p>
            <button
              type="button"
              onClick={() => setEditingBuild('new')}
              className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container text-[13px] font-semibold cursor-pointer transition-colors"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Create First Build</span>
            </button>
          </section>
        ) : visibleBuilds.length === 0 ? (
          <section className="rounded-xl bg-surface-container-lowest border border-outline-variant/45 p-10 text-center flex flex-col items-center gap-3">
            <p className="text-[13px] text-on-surface-variant">
              No builds match your current filter.
            </p>
            <button
              type="button"
              onClick={() => {
                setBuildFilter('all');
                setSearchQuery('');
              }}
              className="px-3.5 py-1.5 rounded-md bg-surface-container-high border border-outline-variant/45 text-[12px] font-semibold text-on-surface hover:border-primary cursor-pointer"
            >
              Reset Filters
            </button>
          </section>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {visibleBuilds.map((b) => {
              const startIds = b.startingItemIds ?? [];
              const coreIds = b.coreItemIds ?? [];
              const situationalIds = b.situationalItemIds ?? [];
              const totalGold =
                sumItemGold(startIds, itemCatalog) + sumItemGold(coreIds, itemCatalog);
              const previewItems = coreIds.length > 0 ? coreIds : startIds;
              const safeUrl = getSafeBuildUrl(b.url);

              return (
                <article
                  key={b.id}
                  className="group p-4 rounded-xl bg-surface-container-lowest border border-outline-variant/45 hover:border-primary/60 hover:bg-surface-container-low hover:-translate-y-0.5 transition-all duration-150 flex flex-col gap-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setViewingBuild(b)}
                      className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 rounded"
                    >
                      <ChampionIcon
                        championName={b.champ}
                        className="w-11 h-11 border border-outline-variant/60 shrink-0 group-hover:scale-105 transition-transform duration-150"
                        roundedClass="rounded-lg"
                      />
                      <div className="min-w-0 flex-1">
                        <h2 className="font-headline text-[15px] font-semibold text-on-surface truncate">
                          {b.title}
                        </h2>
                        <div className="flex items-center gap-2 font-mono text-[11px] text-on-surface-variant tabular-nums">
                          <span>{b.champ}</span>
                          {totalGold > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{formatGold(totalGold)}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      {safeUrl && (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          title="Open source link"
                          aria-label={`Open source link for ${b.title}`}
                          className="p-1.5 rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteBuild(b.id);
                        }}
                        title="Delete build"
                        aria-label={`Delete ${b.title}`}
                        className="p-1.5 rounded text-on-surface-variant hover:text-error hover:bg-surface-container-high transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setViewingBuild(b)}
                    className="flex flex-col gap-2 text-left cursor-pointer"
                  >
                    {previewItems.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {previewItems.slice(0, 6).map((itemId, idx) => (
                          <ItemIcon
                            key={`${b.id}-${itemId}-${idx}`}
                            itemId={itemId}
                            label={getItemName(itemId, itemCatalog)}
                            className="w-8 h-8"
                          />
                        ))}
                        {situationalIds.length > 0 && (
                          <span className="font-mono text-[11px] text-on-surface-variant pl-1 tabular-nums">
                            +{situationalIds.length} flex
                          </span>
                        )}
                      </div>
                    ) : safeUrl ? (
                      <span className="font-mono text-[11px] text-on-surface-variant truncate">
                        {safeUrl}
                      </span>
                    ) : (
                      <span className="text-[12px] text-on-surface-variant">
                        Click to add items and notes
                      </span>
                    )}

                    {b.runesNote && (
                      <span className="text-[12px] text-on-surface-variant line-clamp-2">
                        {b.runesNote}
                      </span>
                    )}
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {viewingBuild && (
        <BuildViewerModal
          build={viewingBuild}
          catalog={itemCatalog}
          onClose={() => setViewingBuild(null)}
          onEdit={(build) => {
            setViewingBuild(null);
            setEditingBuild(build);
          }}
          onDelete={onDeleteBuild}
        />
      )}

      {editingBuild !== null && (
        <BuildBuilderModal
          initialBuild={editingBuild === 'new' ? null : editingBuild}
          catalog={itemCatalog}
          catalogLoading={catalogLoading}
          onClose={() => setEditingBuild(null)}
          onSave={onSaveBuild}
        />
      )}
    </div>
  );
}
