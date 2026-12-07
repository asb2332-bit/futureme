import React, { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

const MIN_SIZE = 5;
const INTERACTION_INTERVAL = 55; // 18/s leaves room below the gateway's 20/s drag budget for the final flush.

function blockStyle(block) {
  return {
    left: `${block.x}%`, top: `${block.y}%`, width: `${block.width}%`, height: `${block.height}%`,
    zIndex: block.z || 0, transform: `rotate(${block.rotation || 0}deg)`
  };
}

function AudioPreview({ url }) {
  const container = useRef(null);
  useEffect(() => {
    const pill = document.createElement("div");
    pill.className = "pb audio";
    pill.dataset.src = url;
    pill.innerHTML = Postal.audioPillHTML();
    container.current.replaceChildren(pill);
    Postal.wireAudio(container.current);
    return () => {
      if (pill.classList.contains("playing")) Postal.stopAudio();
      pill.remove();
    };
  }, [url]);
  return <div ref={container} className="audio-preview" />;
}

function Handle({ direction, onStart }) {
  return <button type="button" contentEditable={false} className={`resize-handle resize-${direction}`} aria-label={`Resize ${direction}`} onPointerDown={(event) => onStart(event, "resize", direction)} />;
}

function selectionOffsets(element) {
  const selection = document.getSelection();
  if (!selection?.rangeCount || !element.contains(selection.anchorNode) || !element.contains(selection.focusNode)) return { start: 0, end: 0 };
  const offset = (node, position) => {
    const range = document.createRange(); range.selectNodeContents(element); range.setEnd(node, position); return range.toString().length;
  };
  return { start: offset(selection.anchorNode, selection.anchorOffset), end: offset(selection.focusNode, selection.focusOffset) };
}

function PosterIsland({ poster, activeEditors = [], messageText, selectedBlockId, mediaUrls = {}, onSelect, onBlockChange, onTextChange, onTextCompositionStart, onTextCompositionEnd, onInteractionStart, onInteractionEnd, onMediaMetadata }) {
  const canvasRef = useRef(null);
  const interactionRef = useRef(null);
  const composingBlocksRef = useRef(new Map());
  const [editingTextId, setEditingTextId] = useState(null);
  const callbacksRef = useRef({ onBlockChange, onInteractionEnd, onTextCompositionStart, onTextCompositionEnd });
  callbacksRef.current = { onBlockChange, onInteractionEnd, onTextCompositionStart, onTextCompositionEnd };

  useEffect(() => {
    const preview = (interaction, patch) => {
      const block = { ...interaction.block, ...patch };
      const element = interaction.element;
      if (!element?.isConnected) return;
      element.style.left = `${block.x}%`; element.style.top = `${block.y}%`;
      element.style.width = `${block.width}%`; element.style.height = `${block.height}%`;
      element.style.transform = `rotate(${block.rotation || 0}deg)`;
    };
    const flush = (interaction) => {
      clearTimeout(interaction.timer);
      interaction.timer = null;
      if (!interaction.patch) return;
      callbacksRef.current.onBlockChange(interaction.id, interaction.patch, interaction.mode);
      interaction.patch = null;
      interaction.lastSent = performance.now();
    };
    const move = (event) => {
      const interaction = interactionRef.current;
      if (!interaction) return;
      const { block, bounds, startX, startY, mode, direction } = interaction;
      const xChange = ((event.clientX - startX) / bounds.width) * 100;
      const yChange = ((event.clientY - startY) / bounds.height) * 100;
      let patch;
      if (mode === "drag") {
        patch = { x: Math.max(0, Math.min(100 - block.width, block.x + xChange)), y: Math.max(0, Math.min(100 - block.height, block.y + yChange)) };
      } else if (mode === "rotate") {
        const centerX = bounds.left + ((block.x + block.width / 2) / 100) * bounds.width;
        const centerY = bounds.top + ((block.y + block.height / 2) / 100) * bounds.height;
        patch = { rotation: Math.round(Math.atan2(event.clientY - centerY, event.clientX - centerX) * (180 / Math.PI) + 90) };
      } else {
        const right = block.x + block.width;
        const bottom = block.y + block.height;
        if (block.aspect_ratio) {
          const canvasRatio = bounds.width / bounds.height;
          let width = direction.match(/[ew]/) ? block.width + (direction.includes("e") ? xChange : -xChange) : (block.height + (direction.includes("s") ? yChange : -yChange)) * block.aspect_ratio / canvasRatio;
          const maxWidth = Math.min(direction.includes("w") ? right : 100 - block.x, (direction.includes("n") ? bottom : 100 - block.y) * block.aspect_ratio / canvasRatio);
          width = Math.max(MIN_SIZE, Math.min(maxWidth, width));
          const height = width * canvasRatio / block.aspect_ratio;
          patch = { width, height, x: direction.includes("w") ? right - width : block.x, y: direction.includes("n") ? bottom - height : block.y };
        } else {
          patch = { x: block.x, y: block.y, width: block.width, height: block.height };
          if (direction.includes("e")) patch.width = Math.max(MIN_SIZE, Math.min(100 - block.x, block.width + xChange));
          if (direction.includes("s")) patch.height = Math.max(MIN_SIZE, Math.min(100 - block.y, block.height + yChange));
          if (direction.includes("w")) { patch.width = Math.max(MIN_SIZE, Math.min(right, block.width - xChange)); patch.x = right - patch.width; }
          if (direction.includes("n")) { patch.height = Math.max(MIN_SIZE, Math.min(bottom, block.height - yChange)); patch.y = bottom - patch.height; }
        }
      }
      interaction.patch = patch;
      preview(interaction, patch);
      const wait = INTERACTION_INTERVAL - (performance.now() - interaction.lastSent);
      if (wait <= 0) flush(interaction);
      else if (!interaction.timer) interaction.timer = setTimeout(() => {
        if (interactionRef.current === interaction) flush(interaction);
      }, wait);
    };
    const stop = () => {
      const interaction = interactionRef.current;
      if (!interaction) return;
      flush(interaction);
      callbacksRef.current.onInteractionEnd?.();
      interactionRef.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", stop); window.removeEventListener("pointercancel", stop);
      stop();
    };
  }, []);

  const start = (event, id, block, mode = "drag", direction) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const element = event.currentTarget.closest(".poster-block");
    onInteractionStart?.();
    onSelect(id);
    interactionRef.current = { id, block: { ...block }, element, bounds: canvasRef.current.getBoundingClientRect(), startX: event.clientX, startY: event.clientY, mode, direction, lastSent: 0, patch: null, timer: null };
  };
  const handles = (id, block) => <>
    {["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((direction) => <Handle key={direction} direction={direction} onStart={(event) => start(event, id, block, "resize", direction)} />)}
    <button type="button" contentEditable={false} className="rotate-handle" aria-label="Rotate block" onPointerDown={(event) => start(event, id, block, "rotate")} />
  </>;
  const textBlock = (id, text, block) => {
    const selected = selectedBlockId === id;
    const label = block.kind === "title" ? "Title" : block.kind === "message" ? "Message" : "Text block";
    const composing = composingBlocksRef.current.get(id);
    const displayText = composing?.text ?? text;
    const editing = editingTextId === id;
    return <div key={id} className={`pb ${block.kind === "text" ? "note" : block.kind} poster-block sealed-block poster-${block.kind}-block${selected ? " selected" : ""}`} style={blockStyle(block)} aria-label={label} data-block-id={id}
      onPointerDown={(event) => { if (!(editing && event.target.closest?.(".poster-text-editor"))) start(event, id, block); }}>
      <div className="poster-text-editor" contentEditable={editing && block.kind !== "title"} suppressContentEditableWarning
        onDoubleClick={(event) => { event.preventDefault(); event.stopPropagation(); if (block.kind === "title") return; const editor = event.currentTarget; setEditingTextId(id); requestAnimationFrame(() => editor.focus()); }}
        onPointerDown={(event) => { if (editing) event.stopPropagation(); }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            document.execCommand("insertLineBreak");
            onTextChange(id, event.currentTarget.innerText);
          }
        }}
        onCompositionStart={(event) => {
          composingBlocksRef.current.set(id, { text: event.currentTarget.innerText });
          callbacksRef.current.onTextCompositionStart?.(id, selectionOffsets(event.currentTarget));
        }}
        onCompositionEnd={(event) => {
          const value = event.currentTarget.innerText;
          setTimeout(() => {
            composingBlocksRef.current.delete(id);
            callbacksRef.current.onTextCompositionEnd?.(id, value);
          });
        }}
        onBlur={() => setEditingTextId(null)}
        onInput={(event) => { if (!composingBlocksRef.current.has(id)) onTextChange(id, event.currentTarget.innerText); }}>
        {displayText || (block.kind === "title" ? "Your title" : block.kind === "message" ? "Your sealed message" : "New text")}
      </div>{selected && handles(id, block)}
    </div>;
  };
  const mediaBlock = (id, block) => {
    const url = block.image_url || mediaUrls[block.attachment_id];
    if (!url) return null;
    const selected = selectedBlockId === id;
    const media = block.kind === "image" ? <img src={url} alt="Capsule image" onLoad={(event) => onMediaMetadata(id, { aspectRatio: event.currentTarget.naturalWidth / event.currentTarget.naturalHeight })} /> :
      block.kind === "video" ? <video controls src={url} onPointerDown={(event) => event.stopPropagation()} onLoadedMetadata={(event) => onMediaMetadata(id, { aspectRatio: event.currentTarget.videoWidth / event.currentTarget.videoHeight })} /> :
        <AudioPreview url={url} />;
    return <div key={id} className={`poster-block sealed-block${block.kind === "image" ? " pb photo poster-image-block" : " poster-media-block"}${selected ? " selected" : ""}`} style={blockStyle(block)} onPointerDown={(event) => start(event, id, block)}>
      {media}{block.kind !== "image" && <button type="button" contentEditable={false} className="media-drag-handle" onPointerDown={(event) => start(event, id, block)}>Move</button>}{selected && handles(id, block)}
    </div>;
  };

  const blocks = Object.entries(poster.blocks || {}).filter(([id, block]) => block.visible !== false && !poster.deleted?.[id]).sort(([, left], [, right]) => (left.z || 0) - (right.z || 0));
  return <div ref={canvasRef} className="poster editor-canvas" aria-label="Capsule poster canvas" tabIndex="0" style={{ backgroundColor: poster.theme.background_color, color: poster.theme.accent_color }} data-font={poster.theme.font}>
    {blocks.map(([id, block]) => block.kind === "icon" ?
      <div key={id} className={`poster-block pb icon${selectedBlockId === id ? " selected" : ""}`} aria-label="Icon" style={blockStyle(block)} onPointerDown={event => start(event, id, block)}>
        {poster.theme.icon ?? "⏳"}{selectedBlockId === id && handles(id, block)}
      </div> : ["title", "message", "text"].includes(block.kind) ? textBlock(id, block.kind === "title" ? poster.title : block.kind === "message" ? messageText : block.text, block) : mediaBlock(id, block))}
    {blocks.map(([id, block]) => {
      const editors = activeEditors.filter(editor => editor.block === id);
      if (!editors.length) return null;
      return <div key={`activity-${id}`} aria-hidden="true" className={`remote-selection-frame${block.y < 12 ? " labels-inside" : ""}`} style={{ ...blockStyle(block), "--remote-color": editors[0].color, zIndex: 100001 }}>
        <div className="remote-selection-labels">
          {editors.map(editor => <span key={editor.userId} className="remote-selection-label" style={{ "--remote-color": editor.color }}>
            {editor.email} · {editor.action}
          </span>)}
        </div>
      </div>;
    })}
  </div>;
}

const roots = new WeakMap();
export function render(element, props) {
  let root = roots.get(element);
  if (!root) { root = createRoot(element); roots.set(element, root); }
  flushSync(() => root.render(<PosterIsland {...props} />));
}
