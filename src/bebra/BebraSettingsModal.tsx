import { useState } from '../lib/teact/teact';

import type { BebraSettings } from './settings';

import { callApi } from '../api/gramjs';
import { askApiKeysAgain } from './apiKeys';
import { getBebraSettings, setBebraSettings } from './settings';

import useLastCallback from '../hooks/useLastCallback';

import Button from '../components/ui/Button';
import Checkbox from '../components/ui/Checkbox';
import Modal from '../components/ui/Modal';

import styles from './Bebra.module.scss';

type OwnProps = {
  onClose: NoneToVoidFunction;
};

const OPTIONS: { key: keyof BebraSettings; label: string; subLabel: string }[] = [{
  key: 'noRead',
  label: 'Не отмечать прочитанным',
  subLabel: 'Собеседник не увидит вторую галочку, а у тебя сообщения останутся непрочитанными',
}, {
  key: 'noTyping',
  label: 'Не показывать «печатает…»',
  subLabel: 'И запись голосового тоже',
}, {
  key: 'noOnline',
  label: 'Не показывать «в сети»',
  subLabel: 'Telegram всё равно может показать «в сети», когда ты отправляешь сообщение',
}, {
  key: 'shouldKeepDeleted',
  label: 'Оставлять удалённые сообщения',
  subLabel: 'Только те, что удалили, пока BebraGram открыт. После перезапуска они исчезнут',
}];

const BebraSettingsModal = ({ onClose }: OwnProps) => {
  const [settings, setSettings] = useState(getBebraSettings());

  const handleChange = useLastCallback((key: keyof BebraSettings, isChecked: boolean) => {
    setBebraSettings({ [key]: isChecked });
    setSettings(getBebraSettings());
    void callApi('bebraSetGhost', getBebraSettings());
  });

  return (
    <Modal isOpen title="BebraGram" hasCloseButton isSlim onClose={onClose}>
      {OPTIONS.map(({ key, label, subLabel }) => (
        <Checkbox
          key={key}
          label={label}
          subLabel={subLabel}
          checked={Boolean(settings[key])}
          onCheck={(isChecked) => handleChange(key, isChecked)}
        />
      ))}
      <p className={styles.hint}>
        BebraGram сделан на основе Telegram Web A и AyuGram. Лицензия GPL-3.0.
      </p>
      <Button isText onClick={askApiKeysAgain}>Ввести ключи заново</Button>
    </Modal>
  );
};

export default BebraSettingsModal;
