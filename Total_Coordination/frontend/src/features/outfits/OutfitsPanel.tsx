import { useState, type FormEvent } from 'react';
import {
  BookmarkPlus,
  Clock,
  FolderOpen,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useCoordinatorStore } from '../../store/useCoordinatorStore';

function formatKoreanTimestamp(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  return new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function OutfitsPanel() {
  const outfit = useCoordinatorStore((state) => state.outfit);
  const savedOutfits = useCoordinatorStore((state) => state.savedOutfits);
  const apiMode = useCoordinatorStore((state) => state.apiMode);
  const lastValidationError = useCoordinatorStore((state) => state.lastValidationError);
  const setOutfitName = useCoordinatorStore((state) => state.setOutfitName);
  const saveCurrentOutfit = useCoordinatorStore((state) => state.saveCurrentOutfit);
  const loadOutfit = useCoordinatorStore((state) => state.loadOutfit);
  const removeOutfit = useCoordinatorStore((state) => state.removeOutfit);
  const resetOutfit = useCoordinatorStore((state) => state.resetOutfit);

  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = outfit.outfitName.trim();
    if (!trimmed) {
      setStatusMessage('코디 이름을 입력해 주세요.');
      return;
    }

    setIsSaving(true);
    setStatusMessage(null);
    try {
      const saved = await saveCurrentOutfit(trimmed);
      if (saved) {
        setStatusMessage(`"${saved.name}" 코디가 저장되었습니다.`);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleLoad = (outfitId: string, name: string) => {
    const loaded = loadOutfit(outfitId);
    if (loaded) {
      setStatusMessage(`"${name}" 코디를 불러왔습니다.`);
    }
  };

  const handleDelete = async (outfitId: string, name: string) => {
    const removed = await removeOutfit(outfitId);
    if (removed) {
      setStatusMessage(`"${name}" 코디를 삭제했습니다.`);
    }
  };

  const handleReset = () => {
    resetOutfit();
    setStatusMessage('기본 코디로 초기화되었습니다.');
  };

  const equippedColors = [
    outfit.parts.hair?.colorHex,
    outfit.parts.top?.colorHex,
    outfit.parts.bottom?.colorHex,
    outfit.parts.shoes?.colorHex,
    outfit.makeup.lip.colorHex,
  ].filter((hex): hex is string => typeof hex === 'string');

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-100">현재 코디 저장</h3>
          <span className="rounded-full border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 text-[10px] text-slate-400">
            {apiMode === 'live' ? '클라우드 DB 연동' : '로컬 저장 모드'}
          </span>
        </div>

        <div className="mt-2.5 flex items-center gap-1.5">
          {equippedColors.map((hex, idx) => (
            <span
              key={`${hex}-${idx}`}
              className="h-4 w-4 rounded-full border border-white/20"
              style={{ backgroundColor: hex }}
              title={hex}
            />
          ))}
          <span className="ml-1 text-[11px] text-slate-400">
            악세서리 {outfit.parts.accessories.length}개 착용
          </span>
        </div>

        <form className="mt-3 space-y-2.5" onSubmit={(event) => void handleSave(event)}>
          <div>
            <label htmlFor="outfit-name-input" className="sr-only">
              코디 이름
            </label>
            <input
              id="outfit-name-input"
              type="text"
              value={outfit.outfitName}
              maxLength={80}
              onChange={(event) => setOutfitName(event.target.value)}
              placeholder="예: 미니멀 쇼룸 룩"
              className="w-full rounded-xl border border-slate-700/80 bg-slate-950/85 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-[#d4a574]"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={isSaving || outfit.outfitName.trim().length === 0}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#d4a574] px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-[#e1b78a] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
              {isSaving ? '저장 중...' : '코디 저장'}
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700/80 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-slate-100"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              초기화
            </button>
          </div>
        </form>

        {statusMessage ? (
          <p className="mt-2.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-200">
            {statusMessage}
          </p>
        ) : null}
        {lastValidationError ? (
          <p
            role="alert"
            className="mt-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200"
          >
            {lastValidationError}
          </p>
        ) : null}
      </section>

      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-semibold text-slate-300">저장된 코디 목록</h3>
          <span className="font-mono text-[11px] text-slate-500">{savedOutfits.length}건</span>
        </div>

        {savedOutfits.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 px-4 py-8 text-center">
            <FolderOpen className="mx-auto h-6 w-6 text-slate-600" aria-hidden="true" />
            <p className="mt-2 text-xs text-slate-400">아직 저장된 코디가 없습니다.</p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              위에서 이름을 입력하고 현재 스타일을 저장해 보세요.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {savedOutfits.map((record) => {
              const swatches = [
                record.stateJson.parts.hair?.colorHex,
                record.stateJson.parts.top?.colorHex,
                record.stateJson.parts.bottom?.colorHex,
                record.stateJson.parts.shoes?.colorHex,
                record.stateJson.makeup.lip.colorHex,
              ].filter((hex): hex is string => typeof hex === 'string');

              return (
                <article
                  key={record.id}
                  className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-3.5 transition hover:border-slate-700"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="truncate text-sm font-medium text-slate-100">{record.name}</h4>
                      <div className="mt-1 flex items-center gap-1 text-[11px] text-slate-400">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        <span>{formatKoreanTimestamp(record.createdAt)}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {swatches.map((hex, index) => (
                        <span
                          key={`${record.id}-${index}`}
                          className="h-3 w-3 rounded-full border border-white/20"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleLoad(record.id, record.name)}
                      className="flex-1 rounded-lg border border-[#d4a574]/40 bg-[#d4a574]/15 px-3 py-1.5 text-xs font-medium text-[#f0d0aa] transition hover:bg-[#d4a574]/25"
                    >
                      불러오기
                    </button>
                    <button
                      type="button"
                      aria-label={`${record.name} 삭제`}
                      onClick={() => void handleDelete(record.id, record.name)}
                      className="inline-flex items-center justify-center rounded-lg border border-slate-700/80 bg-slate-950/70 px-2.5 py-1.5 text-xs text-slate-400 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
