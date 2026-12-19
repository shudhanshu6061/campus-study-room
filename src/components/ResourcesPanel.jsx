import React, { useState } from 'react';
import MessageContent from './MessageContent';
import {
  Bookmark,
  Code2,
  Download,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Link2,
  Plus,
  Search,
  Trash2,
  Video,
  X
} from 'lucide-react';

const CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'notes', label: 'Notes' },
  { id: 'pyq', label: 'PYQs' },
  { id: 'assignment', label: 'Assignments' },
  { id: 'code_snippet', label: 'Code' },
  { id: 'video', label: 'Videos' },
  { id: 'link', label: 'Links' },
  { id: 'document', label: 'Documents' },
  { id: 'image', label: 'Images' }
];

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function ResourcesPanel({
  currentUser,
  canModerate,
  resources,
  loading,
  categoryFilter,
  bookmarkedOnly,
  searchQuery,
  onChangeCategory,
  onToggleBookmarkedOnly,
  onChangeSearch,
  onCreateResource,
  onToggleBookmark,
  onDeleteResource,
  onOpenImage,
  onOpenPdf
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [kind, setKind] = useState('link');
  const [category, setCategory] = useState('notes');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [url, setUrl] = useState('');
  const [codeLanguage, setCodeLanguage] = useState('python');
  const [codeContent, setCodeContent] = useState('');
  const [fileDataUrl, setFileDataUrl] = useState('');
  const [fileName, setFileName] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const resetForm = () => {
    setTitle('');
    setDescription('');
    setUrl('');
    setCodeContent('');
    setFileDataUrl('');
    setFileName('');
    setFormError('');
  };

  const handleFilePick = file => {
    if (!file) return;
    setFormError('');
    const reader = new FileReader();
    reader.onload = () => {
      setFileDataUrl(reader.result);
      setFileName(file.name);
      if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, ''));
      if (file.type.startsWith('image/')) setCategory('image');
      else if (file.type === 'application/pdf') setCategory('document');
    };
    reader.onerror = () => setFormError('Could not read file.');
    reader.readAsDataURL(file);
  };

  const handleSubmit = async e => {
    e.preventDefault();
    if (submitting) return;
    setFormError('');
    setSubmitting(true);
    try {
      const res = await onCreateResource({
        title,
        description,
        category,
        kind,
        url,
        codeLanguage,
        codeContent,
        fileDataUrl,
        fileName
      });
      if (res?.error) {
        setFormError(res.error);
        return;
      }
      resetForm();
      setAddOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="study-panel resources-panel">
      <div className="panel-toolbar">
        <div className="filter-pills" role="tablist" aria-label="Resource categories">
          {CATEGORIES.map(c => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={String(categoryFilter === c.id && !bookmarkedOnly)}
              className={`mode-pill ${categoryFilter === c.id && !bookmarkedOnly ? 'is-active' : ''}`}
              onClick={() => {
                if (bookmarkedOnly) onToggleBookmarkedOnly(false);
                onChangeCategory(c.id);
              }}
            >
              {c.label}
            </button>
          ))}
          <button
            type="button"
            className={`mode-pill ${bookmarkedOnly ? 'is-active' : ''}`}
            onClick={() => onToggleBookmarkedOnly(!bookmarkedOnly)}
          >
            <Bookmark className="icon-xs" aria-hidden="true" />
            <span>Bookmarked</span>
          </button>
        </div>

        <div className="resources-right-tools">
          <div className="panel-search-box">
            <Search className="icon-xs" aria-hidden="true" />
            <input
              type="search"
              id="resource-search-input"
              placeholder="Search resources…"
              value={searchQuery}
              onChange={e => onChangeSearch(e.target.value)}
            />
          </div>
          <button
            type="button"
            id="add-resource-btn"
            className="btn-sm"
            onClick={() => {
              resetForm();
              setAddOpen(v => !v);
            }}
          >
            {addOpen ? <X className="icon-xs" aria-hidden="true" /> : <Plus className="icon-xs" aria-hidden="true" />}
            <span>{addOpen ? 'Cancel' : 'Add Resource'}</span>
          </button>
        </div>
      </div>

      {addOpen && (
        <form className="resource-add-form" onSubmit={handleSubmit}>
          <div className="resource-form-grid">
            <div>
              <label htmlFor="res-kind">Resource Type</label>
              <select
                id="res-kind"
                value={kind}
                onChange={e => {
                  const next = e.target.value;
                  setKind(next);
                  if (next === 'youtube') setCategory('video');
                  else if (next === 'snippet') setCategory('code_snippet');
                  else if (next === 'link') setCategory('link');
                  else setCategory('notes');
                }}
              >
                <option value="link">Educational Link</option>
                <option value="youtube">YouTube Video</option>
                <option value="file">File (PDF, Image, Doc)</option>
                <option value="snippet">Code Snippet</option>
              </select>
            </div>
            <div>
              <label htmlFor="res-category">Category</label>
              <select id="res-category" value={category} onChange={e => setCategory(e.target.value)}>
                <option value="notes">Notes</option>
                <option value="pyq">Previous-Year Paper (PYQ)</option>
                <option value="assignment">Assignment</option>
                <option value="document">Document / PDF</option>
                <option value="image">Diagram / Image</option>
                <option value="video">Video Lecture</option>
                <option value="link">Reference Link</option>
                <option value="code_snippet">Code Snippet</option>
              </select>
            </div>
          </div>

          <div className="field">
            <label htmlFor="res-title">Title</label>
            <input
              id="res-title"
              maxLength={120}
              required
              placeholder="e.g., OS 2024 End-Sem PYQ or Dijkstra Implementation"
              value={title}
              onChange={e => setTitle(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="res-desc">Description (optional)</label>
            <input
              id="res-desc"
              maxLength={500}
              placeholder="Brief notes or topic tags…"
              value={description}
              onChange={e => setDescription(e.target.value)}
            />
          </div>

          {(kind === 'link' || kind === 'youtube') && (
            <div className="field">
              <label htmlFor="res-url">{kind === 'youtube' ? 'YouTube URL' : 'URL'}</label>
              <input
                id="res-url"
                type="url"
                required
                placeholder={kind === 'youtube' ? 'https://www.youtube.com/watch?v=...' : 'https://...'}
                value={url}
                onChange={e => setUrl(e.target.value)}
              />
            </div>
          )}

          {kind === 'file' && (
            <div className="field">
              <label htmlFor="res-file">File (PDF, PNG, JPEG, GIF, WebP, DOCX, PPTX, XLSX, TXT, MD)</label>
              <input
                id="res-file"
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,.txt,.md,.docx,.pptx,.xlsx"
                onChange={e => handleFilePick(e.target.files?.[0])}
              />
              {fileName && <small className="panel-sub">Selected: {fileName}</small>}
            </div>
          )}

          {kind === 'snippet' && (
            <>
              <div className="field">
                <label htmlFor="res-lang">Language</label>
                <input
                  id="res-lang"
                  maxLength={24}
                  placeholder="python, js, cpp, sql…"
                  value={codeLanguage}
                  onChange={e => setCodeLanguage(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="res-code">Code</label>
                <textarea
                  id="res-code"
                  rows={5}
                  placeholder="Paste code snippet here…"
                  value={codeContent}
                  onChange={e => setCodeContent(e.target.value)}
                />
              </div>
            </>
          )}

          {formError && <small className="form-error-text">{formError}</small>}
          <div className="actions">
            <button type="submit" id="res-submit-btn" disabled={submitting}>
              {submitting ? 'Saving…' : 'Save Resource'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="panel-empty">Loading resources…</p>
      ) : resources.length === 0 ? (
        <div className="panel-empty-box">
          <FolderOpen className="empty-icon" aria-hidden="true" />
          <p className="empty-title">No study resources yet</p>
          <p className="empty-hint">
            Share lecture notes, PYQs, assignments, YouTube lectures, or code snippets with your group.
          </p>
        </div>
      ) : (
        <div className="resources-grid">
          {resources.map(res => {
            const isPdf = res.mime === 'application/pdf';
            const isImage = res.mime?.startsWith('image/');
            const canDelete = res.uploaderId === currentUser.id || canModerate;
            return (
              <article key={res.id} className="resource-card">
                <div className="resource-card-top">
                  <span className="resource-cat-badge">{res.category.replace('_', ' ')}</span>
                  <div className="resource-card-actions">
                    <button
                      type="button"
                      className={`msg-action-btn ${res.bookmarked ? 'is-bookmarked' : ''}`}
                      title={res.bookmarked ? 'Remove bookmark' : 'Bookmark resource'}
                      onClick={() => onToggleBookmark(res.id)}
                    >
                      <Bookmark className="icon-xs" aria-hidden="true" />
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        className="msg-action-btn"
                        title="Delete resource"
                        onClick={() => onDeleteResource(res.id)}
                      >
                        <Trash2 className="icon-xs" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                <h4 className="resource-title">
                  {res.kind === 'youtube' ? (
                    <Video className="icon-xs" aria-hidden="true" />
                  ) : res.kind === 'snippet' ? (
                    <Code2 className="icon-xs" aria-hidden="true" />
                  ) : isImage ? (
                    <ImageIcon className="icon-xs" aria-hidden="true" />
                  ) : res.kind === 'file' ? (
                    <FileText className="icon-xs" aria-hidden="true" />
                  ) : (
                    <Link2 className="icon-xs" aria-hidden="true" />
                  )}
                  <span>{res.title}</span>
                </h4>

                {res.description && <p className="resource-desc">{res.description}</p>}

                {res.kind === 'youtube' && res.youtubeId && (
                  <a
                    href={res.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="resource-yt-link"
                  >
                    <ExternalLink className="icon-xs" aria-hidden="true" />
                    <span>Watch on YouTube</span>
                  </a>
                )}

                {res.kind === 'link' && res.url && (
                  <a
                    href={res.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="resource-ext-link"
                  >
                    <ExternalLink className="icon-xs" aria-hidden="true" />
                    <span>{res.url}</span>
                  </a>
                )}

                {res.kind === 'snippet' && res.codeContent && (
                  <div className="resource-snippet-preview">
                    <MessageContent
                      body={`\`\`\`${res.codeLanguage || 'text'}\n${res.codeContent}\n\`\`\``}
                    />
                  </div>
                )}

                {res.kind === 'file' && res.url && (
                  <div className="resource-file-actions">
                    {isPdf && (
                      <button
                        type="button"
                        className="secondary btn-sm"
                        onClick={() => onOpenPdf({ url: res.url, name: res.title })}
                      >
                        <Eye className="icon-xs" aria-hidden="true" />
                        <span>Preview PDF</span>
                      </button>
                    )}
                    {isImage && (
                      <button
                        type="button"
                        className="secondary btn-sm"
                        onClick={() =>
                          onOpenImage({
                            src: res.url,
                            alt: res.title,
                            caption: `${res.title} · Shared by ${res.uploaderName}`
                          })
                        }
                      >
                        <Eye className="icon-xs" aria-hidden="true" />
                        <span>View Image</span>
                      </button>
                    )}
                    <a href={`${res.url}?download=1`} download className="doc-download-link">
                      <Download className="icon-xs" aria-hidden="true" />
                      <span>Download{res.sizeBytes ? ` (${formatBytes(res.sizeBytes)})` : ''}</span>
                    </a>
                  </div>
                )}

                <footer className="resource-card-foot">
                  <span>Shared by {res.uploaderName}</span>
                  <time>{new Date(res.createdAt).toLocaleDateString()}</time>
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
