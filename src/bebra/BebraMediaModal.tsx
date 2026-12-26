import {
  memo, useEffect, useMemo, useRef, useState,
} from '../lib/teact/teact';
import { getActions, getGlobal, setGlobal, withGlobal } from '../global';

import type { BebraMediaType } from '../api/gramjs/methods/bebra';
import type { ApiChat, ApiMessage, ApiPeer } from '../api/types';
import type { ThreadId } from '../types';
import type { DurationFilter, SortKey } from './media';
import { MediaViewerOrigin } from '../types';

import { getPeerTitle } from '../global/helpers/peers';
import { addChatMessagesById } from '../global/reducers';
import { selectChat, selectIsChatProtected, selectPeer } from '../global/selectors';
import buildClassName from '../util/buildClassName';
import { isChannelId } from '../util/entities/ids';
import { pause } from '../util/schedulers';
import { callApi } from '../api/gramjs';
import { deleteMedia, getMediaInfo, sendMedia, sortMedia, splitForSending } from './media';

import { useIntersectionObserver } from '../hooks/useIntersectionObserver';
import useLang from '../hooks/useLang';
import useLastCallback from '../hooks/useLastCallback';

import Media from '../components/common/Media';
import RecipientPicker from '../components/common/RecipientPicker';
import Button from '../components/ui/Button';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import Modal from '../components/ui/Modal';

import styles from './Bebra.module.scss';

type OwnProps = {
  chatId: string;
  threadId: ThreadId;
  onClose: NoneToVoidFunction;
};

type StateProps = {
  chat?: ApiChat;
  isProtected?: boolean;
};

type Transfer = { messages: ApiMessage[]; isClean: boolean; to?: ApiPeer };

const TYPES: [BebraMediaType, string][] = [
  ['video', 'Видео'], ['photo', 'Фото'], ['gif', 'GIF'], ['documents', 'Файлы'],
  ['audio', 'Музыка'], ['voice', 'Голосовые'], ['links', 'Ссылки'],
];
const SORTS: [string, string][] = [
  ['date-desc', 'Сначала новые'], ['date-asc', 'Сначала старые'],
  ['duration-desc', 'Сначала длинные'], ['duration-asc', 'Сначала короткие'],
  ['size-desc', 'Сначала большие'], ['size-asc', 'Сначала маленькие'],
];
const FILTERS: [DurationFilter, string][] = [
  ['all', 'Любая длительность'], ['short', 'До 1 минуты'], ['medium', 'От 1 до 3 минут'], ['long', 'От 3 минут'],
];
const GRID_TYPES = new Set<BebraMediaType>(['video', 'photo', 'gif']);
const PAGE_PAUSE = 400;
const VISIBLE_STEP = 90;
const PRELOAD_DISTANCE = 1200;
const SECONDS_PER_PART = 4;
const RISKY_COUNT = 1000;
const BYTES_IN_MB = 1024 ** 2;

const BebraMediaModal = ({
  chatId, threadId, chat, isProtected, onClose,
}: OwnProps & StateProps) => {
  const { openMediaViewer, focusMessage, showNotification } = getActions();
  const lang = useLang();
  const containerRef = useRef<HTMLDivElement>();
  const runRef = useRef(0);

  const [type, setType] = useState<BebraMediaType>('video');
  const [sort, setSort] = useState('date-desc');
  const [filter, setFilter] = useState<DurationFilter>('all');
  const [messages, setMessages] = useState<ApiMessage[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [visibleCount, setVisibleCount] = useState(VISIBLE_STEP);
  const [selected, setSelected] = useState<Set<number> | undefined>();
  const [transfer, setTransfer] = useState<Transfer | undefined>();
  const [isDeleting, setIsDeleting] = useState(false);
  const [typedCount, setTypedCount] = useState('');
  const [progress, setProgress] = useState<string | undefined>();

  const { observe } = useIntersectionObserver({ rootRef: containerRef, throttleMs: 200 });

  useEffect(() => {
    let isCancelled = false;

    async function load() {
      let offsetId = 0;
      let loaded: ApiMessage[] = [];
      setMessages([]);
      setSelected(undefined);
      setIsLoading(true);
      setVisibleCount(VISIBLE_STEP);

      while (chat && !isCancelled) {
        const result = await callApi('bebraFetchMedia', { chat, threadId, type, offsetId });
        if (isCancelled) return;
        if (!result) {
          showNotification({ message: 'Не получилось загрузить список до конца' });
          break;
        }
        loaded = loaded.concat(result.messages);
        setMessages(loaded);
        setTotalCount(result.totalCount);
        if (!result.nextOffsetId || result.nextOffsetId === offsetId) break;
        offsetId = result.nextOffsetId;
        await pause(PAGE_PAUSE);
      }
      if (!isCancelled) setIsLoading(false);
    }

    void load();
    return () => { isCancelled = true; };
    // eslint-disable-next-line react-hooks-static-deps/exhaustive-deps
  }, [chatId, threadId, type]);

  // Leaving the window must not leave a long job behind
  useEffect(() => () => { runRef.current++; }, []);

  const hasDuration = type === 'video' || type === 'audio' || type === 'voice';
  const shownMessages = useMemo(() => {
    const [key, direction] = sort.split('-');
    return sortMedia(messages, key as SortKey, direction === 'asc', hasDuration ? filter : 'all');
  }, [messages, sort, filter, hasDuration]);
  const selectedMessages = useMemo(
    () => (selected ? shownMessages.filter(({ id }) => selected.has(id)) : []), [selected, shownMessages],
  );
  const isAllSelected = shownMessages.length > 0 && selectedMessages.length === shownMessages.length;
  const sendable = useMemo(() => selectedMessages.filter((message) => (
    !message.isProtected && !getMediaInfo(message).isClosed
  )), [selectedMessages]);

  const handleScroll = useLastCallback(() => {
    const { scrollTop, clientHeight, scrollHeight } = containerRef.current!;
    if (scrollTop + clientHeight > scrollHeight - PRELOAD_DISTANCE && visibleCount < shownMessages.length) {
      setVisibleCount(visibleCount + VISIBLE_STEP);
    }
  });

  const handleSelectAll = useLastCallback(() => {
    setSelected(isAllSelected ? undefined : new Set(shownMessages.map(({ id }) => id)));
  });

  const handleClick = useLastCallback((messageId: number) => {
    if (selected) {
      const newSelected = new Set(selected);
      if (!newSelected.delete(messageId)) newSelected.add(messageId);
      setSelected(newSelected.size ? newSelected : undefined);
      return;
    }

    if (GRID_TYPES.has(type)) {
      const message = messages.find(({ id }) => id === messageId)!;
      setGlobal(addChatMessagesById(getGlobal(), chatId, { [messageId]: message }));
      openMediaViewer({ chatId, threadId, messageId, origin: MediaViewerOrigin.SearchResult });
    } else {
      onClose();
      focusMessage({ chatId, threadId, messageId });
    }
  });

  const handleRecipient = useLastCallback((peerId: string) => {
    const to = selectPeer(getGlobal(), peerId);
    if (to && transfer) setTransfer({ ...transfer, to });
  });

  const runJob = useLastCallback(async (job: (getIsStopped: () => boolean) => Promise<string>) => {
    const run = ++runRef.current;
    try {
      const message = await job(() => runRef.current !== run);
      showNotification({ message });
    } catch (err: any) {
      showNotification({ message: `Не получилось: ${err.message}` });
    }
    setProgress(undefined);
  });

  const handleSend = useLastCallback(() => {
    const { messages: toSend, isClean, to } = transfer!;
    setTransfer(undefined);
    void runJob(async (getIsStopped) => {
      const count = await sendMedia({
        from: chat!, to: to!, messages: toSend, isClean, onProgress: setProgress, getIsStopped,
      });
      setSelected(undefined);
      return `Переслано: ${count} из ${toSend.length}`;
    });
  });

  const handleDelete = useLastCallback(() => {
    const toDelete = selectedMessages;
    if (typedCount.trim() !== String(toDelete.length)) return;
    setIsDeleting(false);
    void runJob(async (getIsStopped) => {
      const count = await deleteMedia(chat!, toDelete, setProgress, getIsStopped);
      const deletedIds = new Set(toDelete.slice(0, count).map(({ id }) => id));
      setMessages(messages.filter(({ id }) => !deletedIds.has(id)));
      setSelected(undefined);
      return `Удалено: ${count} из ${toDelete.length}`;
    });
  });

  const handleCopyLinks = useLastCallback(() => {
    const username = chat!.usernames?.find(({ isActive }) => isActive)?.username;
    const start = username || `c/${chatId.replace('-100', '')}`;
    void navigator.clipboard.writeText(selectedMessages.map(({ id }) => `https://t.me/${start}/${id}`).join('\n'));
    showNotification({ message: `Скопировано ссылок: ${selectedMessages.length}` });
  });

  const openDeleting = useLastCallback(() => {
    setTypedCount('');
    setIsDeleting(true);
  });

  const partsCount = transfer ? splitForSending(transfer.messages, transfer.isClean).length : 0;

  return (
    <Modal
      isOpen
      title={chat ? `Медиа: ${chat.title || 'чат'}` : 'Медиа'}
      hasCloseButton
      className={styles.root}
      contentClassName={styles.mediaContent}
      onClose={onClose}
    >
      <div className={styles.controls}>
        {renderSelect('Раздел', type, TYPES, (value) => setType(value as BebraMediaType))}
        {renderSelect('Порядок', sort, SORTS, setSort)}
        {hasDuration && renderSelect(
          'Длительность', filter, FILTERS, (value) => setFilter(value as DurationFilter),
        )}
      </div>
      <div className={styles.status}>
        <span className={styles.statusText}>
          {selected ? `Выделено: ${selectedMessages.length}`
            : isLoading ? `Загружаю: ${messages.length} из ${totalCount || '…'}`
              : `Всего: ${shownMessages.length}`}
        </span>
        <Button isText size="tiny" fluid disabled={isLoading || !shownMessages.length} onClick={handleSelectAll}>
          {isAllSelected ? 'Снять' : 'Выделить всё'}
        </Button>
      </div>
      <div
        ref={containerRef}
        className={buildClassName(styles.list, GRID_TYPES.has(type) && styles.grid, 'custom-scroll')}
        onScroll={handleScroll}
      >
        {shownMessages.slice(0, visibleCount).map((message) => (GRID_TYPES.has(type) ? (
          <Media
            key={message.id}
            message={message}
            idPrefix="bebra-media"
            className={selected?.has(message.id) ? styles.selected : undefined}
            isProtected={isProtected || message.isProtected}
            observeIntersection={observe}
            onClick={handleClick}
          />
        ) : renderRow(message)))}
      </div>
      {(selected || progress) && (
        <div className={styles.actions}>
          {progress ? (
            <>
              <span className={styles.statusText}>{progress}</span>
              <Button size="tiny" fluid onClick={() => { runRef.current++; }}>Стоп</Button>
            </>
          ) : (
            <>
              {!isProtected && Boolean(sendable.length) && (
                <>
                  <Button size="tiny" fluid onClick={() => setTransfer({ messages: sendable, isClean: false })}>
                    Переслать
                  </Button>
                  <Button size="tiny" fluid onClick={() => setTransfer({ messages: sendable, isClean: true })}>
                    Только медиа
                  </Button>
                </>
              )}
              {isChannelId(chatId) && <Button size="tiny" fluid onClick={handleCopyLinks}>Ссылки</Button>}
              <Button size="tiny" fluid color="danger" onClick={openDeleting}>Удалить</Button>
              {isProtected && <span className={styles.hint}>Владелец запретил пересылку</span>}
            </>
          )}
        </div>
      )}
      <RecipientPicker
        isOpen={Boolean(transfer && !transfer.to)}
        searchPlaceholder="Куда переслать"
        onSelectRecipient={handleRecipient}
        onClose={() => setTransfer(undefined)}
      />
      <ConfirmDialog
        isOpen={Boolean(transfer?.to)}
        title="Точно переслать?"
        confirmLabel="Переслать"
        confirmHandler={handleSend}
        onClose={() => setTransfer(undefined)}
      >
        {transfer?.to && (
          <p>
            {`${transfer.messages.length} шт. в «${getPeerTitle(lang, transfer.to)}», ${transfer.isClean
              ? 'без подписей, спойлеров и пометки «Переслано из»' : 'вместе с подписями'}. Займёт примерно ${
              Math.ceil(partsCount * SECONDS_PER_PART / 60)} мин, не закрывай это окно.${
              transfer.messages.length > RISKY_COUNT
                ? ' Это много: Telegram может на время запретить тебе пересылку.' : ''}`}
          </p>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={isDeleting}
        title={`Удалить ${selectedMessages.length}?`}
        confirmLabel="Удалить"
        confirmIsDestructive
        isConfirmDisabled={typedCount.trim() !== String(selectedMessages.length)}
        confirmHandler={handleDelete}
        onClose={() => setIsDeleting(false)}
      >
        <p>
          {`Удалится ${isChannelId(chatId) ? 'у всех' : 'только у тебя'}, вернуть нельзя. Чтобы подтвердить, напиши ${
            selectedMessages.length}.`}
        </p>
        <input
          className={styles.input}
          inputMode="numeric"
          value={typedCount}
          aria-label="Число файлов"
          onChange={(e) => setTypedCount(e.currentTarget.value)}
        />
      </ConfirmDialog>
    </Modal>
  );

  function renderSelect(label: string, value: string, options: [string, string][], onChange: (value: string) => void) {
    return (
      <select
        className={styles.select}
        aria-label={label}
        value={value}
        disabled={Boolean(progress)}
        onChange={(e) => onChange(e.currentTarget.value)}
      >
        {options.map(([key, text]) => <option key={key} value={key} selected={key === value}>{text}</option>)}
      </select>
    );
  }

  function renderRow(message: ApiMessage) {
    const { document, audio, text } = message.content;
    const { size } = getMediaInfo(message);
    const title = document?.fileName || audio?.title || audio?.fileName || text?.text || 'Голосовое сообщение';
    const date = new Date(message.date * 1000).toLocaleDateString('ru');
    return (
      <button
        key={message.id}
        type="button"
        className={buildClassName(styles.row, selected?.has(message.id) && styles.selected)}
        onClick={() => handleClick(message.id)}
      >
        <span className={styles.rowTitle}>{title}</span>
        <span className={styles.hint}>{size ? `${(size / BYTES_IN_MB).toFixed(1)} МБ · ${date}` : date}</span>
      </button>
    );
  }
};

export default memo(withGlobal<OwnProps>((global, { chatId }): Complete<StateProps> => ({
  chat: selectChat(global, chatId),
  isProtected: selectIsChatProtected(global, chatId),
}))(BebraMediaModal));
