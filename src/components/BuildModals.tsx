import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { SavedBuild } from '../types';
import {
  formatGold,
  getItemName,
  searchCatalogItems,
  sumItemGold,
  type ItemCatalogMap,
} from '../utils/itemCatalog';
import { ChampionIcon, ItemIcon } from './ChampionIcon';

type BuildRowKey = 'startingItemIds' | 'coreItemIds' | 'situationalItemIds';

const BUILD_ROWS: { key: BuildRowKey; label: string; hint: string }[] = [
  { key: 'startingItemIds', label: 'Starting', hint: 'Early lane setup' },
  { key: 'coreItemIds', label: 'Core', hint: 'Main item spike' },
  { key: 'situationalItemIds', label: 'Situational', hint: 'Flex & matchup options' },
];

export function getSafeBuildUrl(raw?: string): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

interface BuildViewerModalProps {
  build: SavedBuild;
  catalog: ItemCatalogMap;
  onClose: () => void;
  onEdit: (build: SavedBuild) => void;
  onDelete: (id: number) => void;
}

export function BuildViewerModal({
  build,
  catalog,
  onClose,
  onEdit,
  onDelete,
}: BuildViewerModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const startingIds = build.startingItemIds ?? [];
  const coreIds = build.coreItemIds ?? [];
  const situationalIds = build.situationalItemIds ?? [];
  const startGold = sumItemGold(startingIds, catalog);
  const coreGold = sumItemGold(coreIds, catalog);
  const totalGold = startGold + coreGold;
  const safeUrl = getSafeBuildUrl(build.url);
  const hasAnyItems = startingIds.length > 0 || coreIds.length > 0 || situationalIds.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`${build.champ} build details`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-md bg-surface-container-lowest border border-outline-variant shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-outline-variant flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <ChampionIcon
              championName={build.champ}
              className="w-11 h-11 border border-outline-variant shrink-0"
              roundedClass="rounded-md"
            />
            <div className="min-w-0">
              <h2 className="font-headline text-[18px] font-bold text-on-surface truncate">
                {build.title}
              </h2>
              <p className="font-mono text-[12px] text-on-surface-variant tabular-nums">
                {build.champ}
                {totalGold > 0 ? ` · ${formatGold(totalGold)} (Start + Core)` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close build viewer"
            className="p-1.5 rounded-md text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 flex flex-col gap-5">
          {/* Runes & Summoner Spells */}
          {(build.runesNote || build.spellsNote) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {build.runesNote && (
                <div className="p-3 rounded-md bg-surface-container-low border border-outline-variant flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-on-surface-variant">
                    Runes
                  </span>
                  <p className="text-[13px] text-on-surface whitespace-pre-line">
                    {build.runesNote}
                  </p>
                </div>
              )}
              {build.spellsNote && (
                <div className="p-3 rounded-md bg-surface-container-low border border-outline-variant flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-on-surface-variant">
                    Summoner Spells
                  </span>
                  <p className="text-[13px] text-on-surface whitespace-pre-line">
                    {build.spellsNote}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Item Rows */}
          {hasAnyItems ? (
            <div className="flex flex-col gap-4">
              {BUILD_ROWS.map(({ key, label }) => {
                const ids = build[key] ?? [];
                if (ids.length === 0) return null;
                const rowGold = sumItemGold(ids, catalog);
                return (
                  <div key={key} className="flex flex-col gap-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-headline text-[14px] font-semibold text-on-surface">
                        {label}
                      </span>
                      {rowGold > 0 && (
                        <span className="font-mono text-[12px] text-on-surface-variant tabular-nums">
                          {formatGold(rowGold)}
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {ids.map((id, idx) => {
                        const info = catalog[id];
                        return (
                          <div
                            key={`${key}-${id}-${idx}`}
                            className="p-2.5 rounded-md bg-surface-container-low border border-outline-variant flex items-center justify-between gap-2.5"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <ItemIcon
                                itemId={id}
                                label={getItemName(id, catalog)}
                                className="w-8 h-8 shrink-0"
                              />
                              <span className="text-[13px] font-medium text-on-surface truncate">
                                {info?.name ?? `Item #${id}`}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-on-surface-variant tabular-nums shrink-0">
                              {info ? formatGold(info.gold) : '—'}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p-6 rounded-md bg-surface-container-low border border-outline-variant text-center flex flex-col items-center gap-2">
              <p className="text-[13px] text-on-surface-variant">
                No items added to this build yet.
              </p>
              <button
                type="button"
                onClick={() => onEdit(build)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-on-primary text-[12px] font-semibold cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add Items</span>
              </button>
            </div>
          )}

          {safeUrl && (
            <div className="pt-3 border-t border-outline-variant flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-on-surface-variant truncate max-w-md">
                {safeUrl}
              </span>
              <a
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary text-[12px] font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Open Source</span>
              </a>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-outline-variant bg-surface-container-low flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onDelete(build.id);
              onClose();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-outline-variant text-on-surface-variant hover:text-error hover:border-error text-[12px] font-semibold transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Delete</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-md border border-outline-variant text-on-surface-variant hover:text-on-surface text-[12px] font-semibold cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => onEdit(build)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container text-[12px] font-semibold transition-colors cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Edit Build</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface BuildBuilderModalProps {
  initialBuild: SavedBuild | null;
  catalog: ItemCatalogMap;
  catalogLoading: boolean;
  onClose: () => void;
  onSave: (build: SavedBuild) => void;
}

export function BuildBuilderModal({
  initialBuild,
  catalog,
  catalogLoading,
  onClose,
  onSave,
}: BuildBuilderModalProps) {
  const [champ, setChamp] = useState(initialBuild?.champ ?? '');
  const [title, setTitle] = useState(initialBuild?.title ?? '');
  const [url, setUrl] = useState(initialBuild?.url ?? '');
  const [runesNote, setRunesNote] = useState(initialBuild?.runesNote ?? '');
  const [spellsNote, setSpellsNote] = useState(initialBuild?.spellsNote ?? '');
  const [startingItemIds, setStartingItemIds] = useState<number[]>(
    initialBuild?.startingItemIds ?? []
  );
  const [coreItemIds, setCoreItemIds] = useState<number[]>(initialBuild?.coreItemIds ?? []);
  const [situationalItemIds, setSituationalItemIds] = useState<number[]>(
    initialBuild?.situationalItemIds ?? []
  );
  const [activeRow, setActiveRow] = useState<BuildRowKey>('coreItemIds');
  const [itemQuery, setItemQuery] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const searchResults = useMemo(
    () => searchCatalogItems(itemQuery, catalog, 24),
    [itemQuery, catalog]
  );

  const rowValues: Record<BuildRowKey, number[]> = {
    startingItemIds,
    coreItemIds,
    situationalItemIds,
  };

  const setRow = (key: BuildRowKey, next: number[]) => {
    if (key === 'startingItemIds') setStartingItemIds(next);
    else if (key === 'coreItemIds') setCoreItemIds(next);
    else setSituationalItemIds(next);
  };

  const handleAddItem = (itemId: number) => {
    const current = rowValues[activeRow];
    if (current.length >= 6) return;
    setRow(activeRow, [...current, itemId]);
  };

  const handleRemoveItem = (key: BuildRowKey, idx: number) => {
    setRow(
      key,
      rowValues[key].filter((_, i) => i !== idx)
    );
  };

  const startCoreGold = sumItemGold(startingItemIds, catalog) + sumItemGold(coreItemIds, catalog);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanChamp = champ.trim();
    if (!cleanChamp) return;
    onSave({
      id: initialBuild?.id ?? Date.now(),
      champ: cleanChamp,
      title: title.trim() || `${cleanChamp} Build`,
      url: url.trim() || undefined,
      startingItemIds,
      coreItemIds,
      situationalItemIds,
      runesNote: runesNote.trim() || undefined,
      spellsNote: spellsNote.trim() || undefined,
      createdAt: initialBuild?.createdAt ?? Date.now(),
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={initialBuild ? 'Edit build' : 'Create new build'}
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-md bg-surface-container-lowest border border-outline-variant shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-outline-variant flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {champ.trim() ? (
              <ChampionIcon
                championName={champ.trim()}
                className="w-9 h-9 border border-outline-variant shrink-0"
                roundedClass="rounded-md"
              />
            ) : null}
            <div className="min-w-0">
              <h2 className="font-headline text-[18px] font-bold text-on-surface truncate">
                {initialBuild ? 'Edit Build' : 'New Build'}
              </h2>
              <p className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                {startCoreGold > 0 ? `${formatGold(startCoreGold)} Start + Core` : 'Pick items below to calculate gold cost'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close build builder"
            className="p-1.5 rounded-md text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 flex flex-col gap-5">
          {/* Identity & Notes */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[12px] font-semibold text-on-surface-variant">Champion</span>
              <input
                type="text"
                required
                value={champ}
                onChange={(e) => setChamp(e.target.value)}
                placeholder="Jhin, Ahri, Lee Sin..."
                className="px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface focus:border-primary focus:outline-none"
              />
            </label>
            <label className="sm:col-span-2 flex flex-col gap-1">
              <span className="text-[12px] font-semibold text-on-surface-variant">Build title</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Fleet Crit vs Poke"
                className="px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface focus:border-primary focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[12px] font-semibold text-on-surface-variant">
                Runes note
              </span>
              <input
                type="text"
                value={runesNote}
                onChange={(e) => setRunesNote(e.target.value)}
                placeholder="Fleet Footwork · PoM · Bloodline · Cut Down"
                className="px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface focus:border-primary focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[12px] font-semibold text-on-surface-variant">
                Summoner spells
              </span>
              <input
                type="text"
                value={spellsNote}
                onChange={(e) => setSpellsNote(e.target.value)}
                placeholder="Flash + Barrier / Cleanse"
                className="px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface focus:border-primary focus:outline-none"
              />
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-semibold text-on-surface-variant">
              Source URL (optional)
            </span>
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://www.onetricks.gg/champions/builds/..."
              className="px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface focus:border-primary focus:outline-none"
            />
          </label>

          {/* 3 Assigned Item Rows */}
          <div className="flex flex-col gap-2.5 pt-2 border-t border-outline-variant">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Target item row"
                className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-surface-container-low border border-outline-variant"
              >
                {BUILD_ROWS.map((row) => {
                  const selected = activeRow === row.key;
                  const count = rowValues[row.key].length;
                  return (
                    <button
                      key={row.key}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setActiveRow(row.key)}
                      className={`px-2.5 py-1 rounded text-[12px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        selected
                          ? 'bg-surface-container-high text-on-surface border border-primary'
                          : 'text-on-surface-variant hover:text-on-surface border border-transparent'
                      }`}
                    >
                      {row.label} ({count}/6)
                    </button>
                  );
                })}
              </div>
              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                Adding to: {BUILD_ROWS.find((r) => r.key === activeRow)?.label}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2">
              {BUILD_ROWS.map((row) => {
                const ids = rowValues[row.key];
                const isSelected = activeRow === row.key;
                const rowGold = sumItemGold(ids, catalog);
                return (
                  <div
                    key={row.key}
                    onClick={() => setActiveRow(row.key)}
                    className={`p-3 rounded-md bg-surface-container-low border transition-colors cursor-pointer flex flex-col gap-2 ${
                      isSelected ? 'border-primary/70' : 'border-outline-variant'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="font-semibold text-on-surface">
                        {row.label}{' '}
                        <span className="font-normal text-on-surface-variant">· {row.hint}</span>
                      </span>
                      <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                        {rowGold > 0 ? formatGold(rowGold) : '0g'}
                      </span>
                    </div>
                    {ids.length === 0 ? (
                      <span className="text-[11px] text-on-surface-variant">
                        Click an item below to add it to {row.label.toLowerCase()}.
                      </span>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ids.map((id, idx) => (
                          <button
                            key={`${row.key}-${id}-${idx}`}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRemoveItem(row.key, idx);
                            }}
                            title={`Remove ${getItemName(id, catalog)}`}
                            className="inline-flex items-center gap-1.5 pl-1 pr-2 py-1 rounded bg-surface-container-lowest border border-outline-variant hover:border-error text-[11px] text-on-surface cursor-pointer transition-colors"
                          >
                            <ItemIcon
                              itemId={id}
                              label={getItemName(id, catalog)}
                              className="w-5 h-5"
                            />
                            <span className="truncate max-w-[120px]">
                              {getItemName(id, catalog)}
                            </span>
                            <X className="w-3 h-3 text-on-surface-variant" aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Searchable Riot Data Dragon Item Picker */}
          <div className="flex flex-col gap-2.5 pt-2 border-t border-outline-variant">
            <div className="relative flex items-center">
              <Search
                className="w-4 h-4 text-on-surface-variant absolute left-3 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={itemQuery}
                onChange={(e) => setItemQuery(e.target.value)}
                placeholder="Search Riot items (Infinity Edge, Collector, Doran's Blade...)"
                aria-label="Search League items"
                className="w-full pl-9 pr-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:outline-none"
              />
            </div>

            {catalogLoading ? (
              <p className="text-[12px] text-on-surface-variant py-4 text-center">
                Loading Riot item catalog…
              </p>
            ) : searchResults.length === 0 ? (
              <p className="text-[12px] text-on-surface-variant py-4 text-center">
                No matching items found.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-56 overflow-y-auto pr-1">
                {searchResults.map((item) => {
                  const rowFull = rowValues[activeRow].length >= 6;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={rowFull}
                      onClick={() => handleAddItem(item.id)}
                      className="p-2 rounded-md bg-surface-container-low border border-outline-variant hover:border-primary disabled:opacity-45 disabled:cursor-not-allowed transition-colors text-left flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <ItemIcon
                          itemId={item.id}
                          label={item.name}
                          className="w-7 h-7 shrink-0"
                        />
                        <div className="min-w-0 flex flex-col">
                          <span className="text-[12px] font-medium text-on-surface truncate">
                            {item.name}
                          </span>
                          <span className="font-mono text-[10px] text-on-surface-variant tabular-nums">
                            {formatGold(item.gold)}
                          </span>
                        </div>
                      </div>
                      <Plus className="w-3.5 h-3.5 text-on-surface-variant shrink-0" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-outline-variant bg-surface-container-low flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-md border border-outline-variant text-on-surface-variant hover:text-on-surface text-[13px] font-semibold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-2 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container text-[13px] font-semibold transition-colors cursor-pointer"
          >
            {initialBuild ? 'Save Changes' : 'Create Build'}
          </button>
        </div>
      </form>
    </div>
  );
}
