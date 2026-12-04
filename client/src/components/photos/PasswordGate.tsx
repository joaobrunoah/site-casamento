import React, { useState } from 'react';

interface Props {
  error: string | null;
  onSubmit: (password: string) => Promise<void>;
}

const PasswordGate: React.FC<Props> = ({ error, onSubmit }) => {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!value.trim() || busy) return;
    setBusy(true);
    try {
      await onSubmit(value.trim());
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="photos-gate" onSubmit={submit}>
      <h1 className="photos-title">Fotos do casamento</h1>
      <p>Digite a senha que você recebeu para ver as fotos.</p>
      <input
        type="password"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Senha"
        autoFocus
        aria-label="Senha"
      />
      {error && <p className="photos-error">{error}</p>}
      <button type="submit" disabled={busy || !value.trim()}>
        {busy ? 'Entrando...' : 'Entrar'}
      </button>
    </form>
  );
};

export default PasswordGate;
