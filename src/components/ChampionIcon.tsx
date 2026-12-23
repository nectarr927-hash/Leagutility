import { useEffect, useState } from 'react';
import { Bookmark, Bug, Flag, Flame, Package, Skull, Swords, Trophy } from 'lucide-react';
import type { EventCategory } from '../types';
import {
  getChampionInitials,
  getChampionPortraitUrl,
  getItemIconUrl,
  useDDragonVersion,
} from '../utils/championIcons';

export function ChampionIcon({
  championName,
  className = 'w-6 h-6',
  roundedClass = 'rounded',
}: {
  championName?: string;
  iconKey?: string;
  className?: string;
  roundedClass?: string;
}) {
  const version = useDDragonVersion();
  const [failed, setFailed] = useState(false);

  const url = championName ? getChampionPortraitUrl(championName, version) : null;

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (url && !failed) {
    return (
      <img
        src={url}
        alt={championName?.replace(/\s*\(You\)\s*$/i, '') ?? 'Champion'}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${className} ${roundedClass} object-cover shrink-0 block`}
      />
    );
  }

  const initials = championName ? getChampionInitials(championName) : '?';
  return (
    <span
      aria-label={championName ?? 'Champion'}
      className={`${className} ${roundedClass} inline-flex items-center justify-center bg-surface-container-high text-on-surface font-mono text-[10px] font-bold shrink-0 select-none`}
    >
      {initials}
    </span>
  );
}

export function ItemIcon({
  itemId,
  label,
  className = 'w-6 h-6',
}: {
  itemId?: number;
  label?: string;
  className?: string;
}) {
  const version = useDDragonVersion();
  const [failed, setFailed] = useState(false);

  const url = typeof itemId === 'number' && itemId > 0 ? getItemIconUrl(itemId, version) : null;

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (url && !failed) {
    return (
      <img
        src={url}
        alt={label ?? `Item ${itemId}`}
        title={label ?? `Item #${itemId}`}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${className} rounded object-cover border border-outline-variant bg-surface-container-low shrink-0 block`}
      />
    );
  }

  return (
    <span
      title={label ?? 'Item'}
      className={`${className} rounded inline-flex items-center justify-center bg-surface-container-high border border-outline-variant text-on-surface-variant shrink-0`}
    >
      <Package className="w-3 h-3" aria-hidden="true" />
    </span>
  );
}

export function EventIcon({
  category,
  className = 'w-3 h-3',
}: {
  category: EventCategory;
  className?: string;
}) {
  switch (category) {
    case 'kills':
      return <Swords className={className} aria-hidden="true" />;
    case 'deaths':
      return <Skull className={className} aria-hidden="true" />;
    case 'baron':
      return <Trophy className={className} aria-hidden="true" />;
    case 'dragon':
      return <Flame className={className} aria-hidden="true" />;
    case 'grubs':
      return <Bug className={className} aria-hidden="true" />;
    case 'herald':
      return <Flag className={className} aria-hidden="true" />;
    case 'bookmark':
      return <Bookmark className={className} aria-hidden="true" />;
  }
}
