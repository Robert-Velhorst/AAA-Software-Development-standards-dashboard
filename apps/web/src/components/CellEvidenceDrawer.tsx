import { useEffect, useState, type SyntheticEvent } from 'react';
import { aaaApi } from '../api/client';
import { useI18n } from '../i18n/useI18n';

export interface MatrixCellPayload {
  slug: string;
  ruleId: string;
  pillar: string;
  severity: string;
  status: string;
  rawStatus: string;
  message: string;
  remediationHint: string | null;
  remediationCommand: string | null;
}

export function CellEvidenceDrawer(props: {
  cell: MatrixCellPayload | null;
  onClose: () => void;
  onWaiverCreated: () => void;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [exceptionType, setExceptionType] = useState('compensating_control');
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [justification, setJustification] = useState('');
  const [compensatingControl, setCompensatingControl] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { cell: activeCell, onClose } = props;

  useEffect(() => {
    setCopied(false);
    setErrorMsg(null);
  }, [activeCell]);

  useEffect(() => {
    if (!activeCell) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [activeCell, onClose]);

  if (!props.cell) return null;
  const { cell } = props;
  const canWaive = cell.status === 'fail' || cell.status === 'warn';

  async function handleCopyCommand(): Promise<void> {
    if (!cell.remediationCommand) return;
    try {
      await navigator.clipboard.writeText(cell.remediationCommand);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function handleWaiverSubmit(ev: SyntheticEvent<HTMLFormElement>): Promise<void> {
    ev.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await aaaApi.createWaiver({
        repoSlug: cell.slug,
        ruleId: cell.ruleId,
        exceptionType,
        justification,
        ...(exceptionType === 'compensating_control' ? { compensatingControl } : {}),
        ...(exceptionType === 'false_positive' ? {} : { expiresInDays }),
      });
      setJustification('');
      setCompensatingControl('');
      props.onWaiverCreated();
      props.onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="drawer-backdrop" role="dialog" aria-modal="true" aria-labelledby="drawer-heading">
      <div className="drawer-panel">
        <div className="filter-bar" style={{ justifyContent: 'space-between' }}>
          <div>
            <div className="kpi-label">{cell.pillar.toUpperCase()} / {cell.severity.toUpperCase()}</div>
            <h2 id="drawer-heading" style={{ margin: '4px 0 0' }}>
              {cell.slug} — <span className="mono">{cell.ruleId}</span>
            </h2>
          </div>
          <button type="button" className="btn btn-sm" onClick={props.onClose}>
            {t.actions.close}
          </button>
        </div>

        <div className="filter-bar">
          <span className={`badge badge-${cell.status.replace(/_/g, '-')}`}>
            Verdict: {cell.status.toUpperCase()}
          </span>
          {cell.rawStatus !== cell.status ? (
            <span className="badge badge-unknown">Raw: {cell.rawStatus.toUpperCase()}</span>
          ) : null}
        </div>

        <div className="card">
          <div className="kpi-label">Evidence</div>
          <p style={{ marginBottom: 0 }}>{cell.message}</p>
        </div>

        {cell.remediationHint ? (
          <div className="card">
            <div className="kpi-label">Passive Remediation Guidance</div>
            <p>{cell.remediationHint}</p>
            {cell.remediationCommand ? (
              <>
                <pre className="code-block">{cell.remediationCommand}</pre>
                <div style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      void handleCopyCommand();
                    }}
                  >
                    {copied ? t.actions.copied : t.actions.copyCommand}
                  </button>
                </div>
              </>
            ) : null}
          </div>
        ) : null}

        {canWaive ? (
          <form
            className="card"
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            onSubmit={(e) => {
              void handleWaiverSubmit(e);
            }}
          >
            <div className="kpi-label">{t.actions.createWaiver}</div>
            {errorMsg ? (
              <div className="alert-banner" role="alert">
                {errorMsg}
              </div>
            ) : null}

            <div className="form-field">
              <label className="form-label" htmlFor="waiver-type">
                Exception Type
              </label>
              <select
                id="waiver-type"
                className="select"
                value={exceptionType}
                onChange={(e) => {
                  setExceptionType(e.target.value);
                }}
              >
                <option value="compensating_control">Compensating Control (7-90d)</option>
                <option value="risk_accepted">Risk Accepted (7-90d)</option>
                <option value="deferred_prototype">Deferred Prototype (7-90d)</option>
                <option value="false_positive">False Positive</option>
              </select>
            </div>

            {exceptionType !== 'false_positive' ? (
              <div className="form-field">
                <label className="form-label" htmlFor="waiver-days">
                  Expiry (7–90 days)
                </label>
                <input
                  id="waiver-days"
                  type="number"
                  min={7}
                  max={90}
                  className="input"
                  value={expiresInDays}
                  onChange={(e) => {
                    setExpiresInDays(Number(e.target.value));
                  }}
                />
              </div>
            ) : null}

            {exceptionType === 'compensating_control' ? (
              <div className="form-field">
                <label className="form-label" htmlFor="waiver-control">
                  Compensating Control Detail
                </label>
                <input
                  id="waiver-control"
                  type="text"
                  required
                  className="input"
                  value={compensatingControl}
                  onChange={(e) => {
                    setCompensatingControl(e.target.value);
                  }}
                  placeholder="Describe firewall/isolation control..."
                />
              </div>
            ) : null}

            <div className="form-field">
              <label className="form-label" htmlFor="waiver-justification">
                Justification (&gt;= 10 characters)
              </label>
              <textarea
                id="waiver-justification"
                required
                minLength={10}
                className="textarea"
                style={{ minHeight: 80 }}
                value={justification}
                onChange={(e) => {
                  setJustification(e.target.value);
                }}
              />
            </div>

            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Saving...' : t.actions.createWaiver}
            </button>
          </form>
        ) : null}
      </div>
    </div>
  );
}
