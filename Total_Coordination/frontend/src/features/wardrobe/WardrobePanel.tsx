import { useEffect, useState, type ComponentType } from 'react';
import {
  Check,
  Footprints,
  Gem,
  Palette,
  Scissors,
  Shirt,
  Sparkles,
} from 'lucide-react';
import type {
  AccessorySlot,
  CatalogItem,
  UiCategoryTab,
} from '@contracts/catalog_types';
import { isValidHexColor, normalizeHexColor } from '../../lib/schemas';
import {
  useCoordinatorStore,
  type EquipablePartCategory,
} from '../../store/useCoordinatorStore';

const CATEGORY_TABS: readonly {
  id: UiCategoryTab;
  label: string;
  icon: ComponentType<{ className?: string }>;
}[] = [
  { id: 'makeup', label: '미용', icon: Sparkles },
  { id: 'hair', label: '헤어', icon: Scissors },
  { id: 'clothing', label: '의상', icon: Shirt },
  { id: 'shoes', label: '신발', icon: Footprints },
  { id: 'accessory', label: '악세서리', icon: Gem },
];

const ACCESSORY_SLOT_LABELS: Readonly<Record<AccessorySlot, string>> = {
  earring: '귀걸이',
  necklace: '목걸이',
  glasses: '아이웨어',
  hat: '모자',
  bag: '가방',
};

const ATELIER_SWATCHES = [
  '#111827',
  '#1F2937',
  '#374151',
  '#5B4E47',
  '#2C1E1A',
  '#D6C7B2',
  '#E5E7EB',
  '#D4AF37',
  '#8C6258',
  '#C85A66',
] as const;

const MAKEUP_SWATCHES: Readonly<Record<'foundation' | 'lip' | 'blush' | 'eyeshadow', readonly string[]>> = {
  foundation: ['#F4DFD0', '#EED0B7', '#E8C3A9', '#D8AC8B', '#C28D6B'],
  lip: ['#C85A66', '#A83F4B', '#D97C7C', '#B85D4F', '#8E354A'],
  blush: ['#E08B8B', '#E8A598', '#D9829B', '#CC7A68', '#D49A89'],
  eyeshadow: ['#8C6258', '#6B4C43', '#A6806E', '#575366', '#9B7E6B'],
};

interface SliderControlProps {
  id: string;
  label: string;
  value: number;
  onChange: (nextValue: number) => void;
}

function SliderControl({ id, label, value, onChange }: SliderControlProps) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[11px]">
        <label htmlFor={id} className="text-slate-300">
          {label}
        </label>
        <span className="font-mono text-[#e7c39a]">{Math.round(value * 100)}%</span>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={value}
        aria-label={label}
        onChange={(event) => {
          const parsed = Number(event.target.value);
          if (Number.isFinite(parsed)) {
            onChange(parsed);
          }
        }}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-800"
      />
    </div>
  );
}

interface ColorControlProps {
  id: string;
  label: string;
  value: string;
  swatches?: readonly string[];
  onChange: (hex: string) => void;
}

function ColorControl({
  id,
  label,
  value,
  swatches = ATELIER_SWATCHES,
  onChange,
}: ColorControlProps) {
  const [draft, setDraft] = useState(value);
  const [isInvalid, setIsInvalid] = useState(false);

  useEffect(() => {
    setDraft(value);
    setIsInvalid(false);
  }, [value]);

  const commitDraft = (raw: string) => {
    const normalized = normalizeHexColor(raw);
    if (isValidHexColor(normalized)) {
      setIsInvalid(false);
      onChange(normalized);
      return true;
    }
    setIsInvalid(true);
    return false;
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="flex items-center gap-1.5 text-[11px] text-slate-300">
          <Palette className="h-3.5 w-3.5 text-[#d4a574]" aria-hidden="true" />
          {label}
        </label>
        <div className="flex items-center gap-1.5">
          <input
            type="color"
            aria-label={`${label} 색상 선택기`}
            value={isValidHexColor(value) ? value : '#1F2937'}
            onChange={(event) => onChange(event.target.value.toUpperCase())}
            className="h-6 w-7 cursor-pointer rounded border border-slate-700 bg-transparent p-0"
          />
          <input
            id={id}
            type="text"
            value={draft}
            aria-label={`${label} HEX`}
            aria-invalid={isInvalid}
            onChange={(event) => {
              const next = event.target.value;
              setDraft(next);
              const normalized = normalizeHexColor(next);
              if (isValidHexColor(normalized)) {
                setIsInvalid(false);
                onChange(normalized);
              }
            }}
            onBlur={() => {
              if (!commitDraft(draft)) {
                setDraft(value);
                setIsInvalid(false);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                commitDraft(draft);
              }
            }}
            maxLength={7}
            className={`w-[82px] rounded-md border bg-slate-950/90 px-2 py-1 font-mono text-[11px] uppercase text-slate-100 outline-none ${
              isInvalid ? 'border-rose-500' : 'border-slate-700 focus:border-[#d4a574]'
            }`}
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {swatches.map((hex) => {
          const isActive = value.toUpperCase() === hex.toUpperCase();
          return (
            <button
              key={hex}
              type="button"
              title={hex}
              aria-label={`${label} 스와치 ${hex}`}
              onClick={() => onChange(hex)}
              className={`h-5 w-5 rounded-full border transition ${
                isActive
                  ? 'scale-110 border-[#f0d0aa] ring-2 ring-[#d4a574]/50'
                  : 'border-white/20 hover:scale-105'
              }`}
              style={{ backgroundColor: hex }}
            />
          );
        })}
      </div>
    </div>
  );
}

interface CatalogCardProps {
  item: CatalogItem;
  isEquipped: boolean;
  onToggle: () => void;
}

function CatalogCard({ item, isEquipped, onToggle }: CatalogCardProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={isEquipped}
      className={`group flex flex-col overflow-hidden rounded-xl border p-2 text-left transition ${
        isEquipped
          ? 'border-[#d4a574]/80 bg-[#d4a574]/10 shadow-md shadow-[#d4a574]/10'
          : 'border-slate-800 bg-slate-950/60 hover:border-slate-600 hover:bg-slate-900/80'
      }`}
    >
      <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-lg bg-slate-900/90">
        <img
          src={item.thumbnailUrl}
          alt={item.name}
          loading="lazy"
          className="h-full w-full object-contain p-2 transition duration-200 group-hover:scale-105"
        />
        {isEquipped ? (
          <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[#d4a574] text-slate-950 shadow">
            <Check className="h-3 w-3 stroke-[3]" aria-hidden="true" />
          </span>
        ) : null}
        {item.supportsMorphs ? (
          <span className="absolute bottom-1.5 left-1.5 rounded bg-slate-950/85 px-1.5 py-0.5 text-[9px] font-medium text-[#e7c39a]">
            Morph
          </span>
        ) : null}
      </div>
      <div className="mt-2 flex items-center justify-between gap-1">
        <span className="truncate text-xs font-medium text-slate-100">{item.name}</span>
      </div>
      <div className="mt-0.5 flex items-center justify-between text-[10px] text-slate-400">
        <span>{item.slot ? ACCESSORY_SLOT_LABELS[item.slot] : isEquipped ? '착용 중' : '미착용'}</span>
        <span
          className="h-2.5 w-2.5 rounded-full border border-white/25"
          style={{ backgroundColor: item.defaultColorHex }}
        />
      </div>
    </button>
  );
}

export function WardrobePanel() {
  const catalog = useCoordinatorStore((state) => state.catalog);
  const outfit = useCoordinatorStore((state) => state.outfit);
  const activeWardrobeTab = useCoordinatorStore((state) => state.activeWardrobeTab);
  const setActiveWardrobeTab = useCoordinatorStore((state) => state.setActiveWardrobeTab);
  const equipPart = useCoordinatorStore((state) => state.equipPart);
  const unequipPart = useCoordinatorStore((state) => state.unequipPart);
  const updatePartMaterial = useCoordinatorStore((state) => state.updatePartMaterial);
  const toggleAccessory = useCoordinatorStore((state) => state.toggleAccessory);
  const updateAccessoryMaterial = useCoordinatorStore((state) => state.updateAccessoryMaterial);
  const updateMakeupLayer = useCoordinatorStore((state) => state.updateMakeupLayer);
  const updateLipMakeup = useCoordinatorStore((state) => state.updateLipMakeup);

  const renderSinglePartSection = (category: EquipablePartCategory, title: string) => {
    const items = catalog.filter((item) => item.category === category);
    const equipped = outfit.parts[category];

    return (
      <section className="space-y-3 rounded-2xl border border-slate-800/90 bg-slate-900/55 p-3.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold tracking-wide text-slate-200">{title}</h3>
          {equipped ? (
            <button
              type="button"
              onClick={() => unequipPart(category)}
              className="rounded-md px-2 py-0.5 text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-rose-300"
            >
              착용 해제
            </button>
          ) : (
            <span className="text-[11px] text-slate-500">미착용</span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          {items.map((item) => {
            const isEquipped = equipped?.itemId === item.id;
            return (
              <CatalogCard
                key={item.id}
                item={item}
                isEquipped={isEquipped}
                onToggle={() => {
                  if (isEquipped) {
                    unequipPart(category);
                  } else {
                    equipPart(category, item.id);
                  }
                }}
              />
            );
          })}
        </div>

        {equipped ? (
          <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <ColorControl
              id={`${category}-color-hex`}
              label={`${title} 컬러`}
              value={equipped.colorHex}
              onChange={(hex) => updatePartMaterial(category, { colorHex: hex })}
            />
            <SliderControl
              id={`${category}-roughness`}
              label={`${title} 러프니스`}
              value={equipped.roughness}
              onChange={(roughness) => updatePartMaterial(category, { roughness })}
            />
            <SliderControl
              id={`${category}-metalness`}
              label={`${title} 메탈릭`}
              value={equipped.metalness ?? 0}
              onChange={(metalness) => updatePartMaterial(category, { metalness })}
            />
          </div>
        ) : null}
      </section>
    );
  };

  const renderMakeupTab = () => {
    const { makeup } = outfit;
    return (
      <div className="space-y-3">
        <section className="space-y-3 rounded-2xl border border-slate-800/90 bg-slate-900/55 p-3.5">
          <h3 className="text-xs font-semibold text-slate-200">파운데이션 (Foundation)</h3>
          <ColorControl
            id="makeup-foundation-hex"
            label="파운데이션 컬러"
            value={makeup.foundation.colorHex}
            swatches={MAKEUP_SWATCHES.foundation}
            onChange={(colorHex) => updateMakeupLayer('foundation', { colorHex })}
          />
          <SliderControl
            id="makeup-foundation-opacity"
            label="파운데이션 커버력"
            value={makeup.foundation.opacity}
            onChange={(opacity) => updateMakeupLayer('foundation', { opacity })}
          />
        </section>

        <section className="space-y-3 rounded-2xl border border-slate-800/90 bg-slate-900/55 p-3.5">
          <h3 className="text-xs font-semibold text-slate-200">립 & 글로스 (Lip)</h3>
          <ColorControl
            id="makeup-lip-hex"
            label="립 컬러"
            value={makeup.lip.colorHex}
            swatches={MAKEUP_SWATCHES.lip}
            onChange={(colorHex) => updateLipMakeup({ colorHex })}
          />
          <SliderControl
            id="makeup-lip-opacity"
            label="립 발색"
            value={makeup.lip.opacity}
            onChange={(opacity) => updateLipMakeup({ opacity })}
          />
          <SliderControl
            id="makeup-lip-gloss"
            label="립 광택"
            value={makeup.lip.gloss}
            onChange={(gloss) => updateLipMakeup({ gloss })}
          />
        </section>

        <section className="space-y-3 rounded-2xl border border-slate-800/90 bg-slate-900/55 p-3.5">
          <h3 className="text-xs font-semibold text-slate-200">블러셔 (Blush)</h3>
          <ColorControl
            id="makeup-blush-hex"
            label="블러셔 컬러"
            value={makeup.blush.colorHex}
            swatches={MAKEUP_SWATCHES.blush}
            onChange={(colorHex) => updateMakeupLayer('blush', { colorHex })}
          />
          <SliderControl
            id="makeup-blush-opacity"
            label="블러셔 강도"
            value={makeup.blush.opacity}
            onChange={(opacity) => updateMakeupLayer('blush', { opacity })}
          />
        </section>

        <section className="space-y-3 rounded-2xl border border-slate-800/90 bg-slate-900/55 p-3.5">
          <h3 className="text-xs font-semibold text-slate-200">아이섀도우 (Eyeshadow)</h3>
          <ColorControl
            id="makeup-eyeshadow-hex"
            label="아이섀도우 컬러"
            value={makeup.eyeshadow.colorHex}
            swatches={MAKEUP_SWATCHES.eyeshadow}
            onChange={(colorHex) => updateMakeupLayer('eyeshadow', { colorHex })}
          />
          <SliderControl
            id="makeup-eyeshadow-opacity"
            label="아이섀도우 음영"
            value={makeup.eyeshadow.opacity}
            onChange={(opacity) => updateMakeupLayer('eyeshadow', { opacity })}
          />
        </section>
      </div>
    );
  };

  const renderAccessoryTab = () => {
    const items = catalog.filter((item) => item.category === 'accessory');
    const equippedAccessories = outfit.parts.accessories;

    return (
      <div className="space-y-3">
        <section className="space-y-3 rounded-2xl border border-slate-800/90 bg-slate-900/55 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-200">다중 슬롯 악세서리</h3>
            <span className="rounded-full bg-[#d4a574]/15 px-2 py-0.5 text-[10px] font-medium text-[#e7c39a]">
              {equippedAccessories.length}개 착용 중
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {items.map((item) => {
              const isEquipped = equippedAccessories.some((acc) => acc.itemId === item.id);
              return (
                <CatalogCard
                  key={item.id}
                  item={item}
                  isEquipped={isEquipped}
                  onToggle={() => toggleAccessory(item.id)}
                />
              );
            })}
          </div>
        </section>

        {equippedAccessories.map((acc) => {
          const itemMeta = items.find((item) => item.id === acc.itemId);
          return (
            <section
              key={acc.slot}
              className="space-y-3 rounded-2xl border border-slate-800/90 bg-slate-900/55 p-3.5"
            >
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-100">
                  {ACCESSORY_SLOT_LABELS[acc.slot]} · {itemMeta?.name ?? acc.itemId}
                </h4>
                <button
                  type="button"
                  onClick={() => toggleAccessory(acc.itemId)}
                  className="text-[11px] text-slate-400 transition hover:text-rose-300"
                >
                  해제
                </button>
              </div>
              <ColorControl
                id={`acc-${acc.slot}-hex`}
                label={`${ACCESSORY_SLOT_LABELS[acc.slot]} 컬러`}
                value={acc.colorHex}
                onChange={(colorHex) => updateAccessoryMaterial(acc.slot, { colorHex })}
              />
              <SliderControl
                id={`acc-${acc.slot}-roughness`}
                label={`${ACCESSORY_SLOT_LABELS[acc.slot]} 러프니스`}
                value={acc.roughness ?? 0.25}
                onChange={(roughness) => updateAccessoryMaterial(acc.slot, { roughness })}
              />
              <SliderControl
                id={`acc-${acc.slot}-metalness`}
                label={`${ACCESSORY_SLOT_LABELS[acc.slot]} 메탈릭`}
                value={acc.metalness}
                onChange={(metalness) => updateAccessoryMaterial(acc.slot, { metalness })}
              />
            </section>
          );
        })}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label="코디 카테고리"
        className="grid grid-cols-5 gap-1 rounded-xl border border-slate-800 bg-slate-950/75 p-1"
      >
        {CATEGORY_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeWardrobeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveWardrobeTab(tab.id)}
              className={`flex flex-col items-center justify-center gap-1 rounded-lg px-1 py-2 text-[11px] font-medium transition ${
                isActive
                  ? 'bg-[#d4a574]/20 text-[#f2d2ab] shadow-inner'
                  : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {activeWardrobeTab === 'makeup' ? renderMakeupTab() : null}
      {activeWardrobeTab === 'hair' ? renderSinglePartSection('hair', '헤어') : null}
      {activeWardrobeTab === 'clothing' ? (
        <div className="space-y-3">
          {renderSinglePartSection('top', '상의')}
          {renderSinglePartSection('bottom', '하의')}
        </div>
      ) : null}
      {activeWardrobeTab === 'shoes' ? renderSinglePartSection('shoes', '신발') : null}
      {activeWardrobeTab === 'accessory' ? renderAccessoryTab() : null}
    </div>
  );
}
