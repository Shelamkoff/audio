/** @typedef {'play'|'pause'|'previous'|'next'|'volume'|'muted'|'more'} ControlIcon */
const svgNamespace = 'http://www.w3.org/2000/svg';
/** @type {Record<ControlIcon,{filled?:string,outline?:string}>} */
const icons = {
  play: {filled:'M8 5L19 12L8 19Z'},
  pause: {filled:'M7 5H10V19H7ZM14 5H17V19H14Z'},
  previous: {filled:'M18 5L8 12L18 19ZM5 5H7V19H5Z'},
  next: {filled:'M6 5L16 12L6 19ZM17 5H19V19H17Z'},
  volume: {outline:'M3 9H7L12 5V19L7 15H3ZM16 9Q19 12 16 15M19 6Q24 12 19 18'},
  muted: {outline:'M3 9H7L12 5V19L7 15H3ZM16 9L22 15M22 9L16 15'},
  more: {filled:'M5 10.5A1.5 1.5 0 1 0 5 13.5A1.5 1.5 0 1 0 5 10.5ZM12 10.5A1.5 1.5 0 1 0 12 13.5A1.5 1.5 0 1 0 12 10.5ZM19 10.5A1.5 1.5 0 1 0 19 13.5A1.5 1.5 0 1 0 19 10.5Z'}
};

/** @param {HTMLElement} button @param {ControlIcon} icon */
export function setControlIcon(button, icon) {
  if (button.dataset.icon === icon) return;
  const doc = button.ownerDocument;
  const svg = doc.createElementNS(svgNamespace, 'svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('focusable','false');
  for (const [kind, data] of Object.entries(icons[icon])) {
    const path = doc.createElementNS(svgNamespace,'path');
    path.setAttribute('d',data);
    path.setAttribute('fill',kind==='filled'?'currentColor':'none');
    if (kind==='outline') {
      path.setAttribute('stroke','currentColor');
      path.setAttribute('stroke-width','1.75');
      path.setAttribute('stroke-linecap','round');
      path.setAttribute('stroke-linejoin','round');
    }
    svg.append(path);
  }
  button.replaceChildren(svg);
  button.dataset.icon=icon;
}

/**
 * A purely visual waveform. The native range input owns all interaction.
 * Geometry changes only when the immutable peaks change; playback updates clip
 * two static SVG layers instead of creating nodes on every timeupdate.
 * @param {Document} doc
 */
export function createTimelineGraphic(doc) {
  const element=doc.createElement('div'); element.className='audio-player__waveform'; element.hidden=true; element.setAttribute('aria-hidden','true');
  const base=doc.createElementNS(svgNamespace,'svg');
  base.setAttribute('preserveAspectRatio','none'); base.setAttribute('focusable','false');
  const playedLayer=doc.createElement('div'); playedLayer.className='audio-player__waveform-played';
  const cursor=doc.createElement('span'); cursor.className='audio-player__playhead';
  element.append(base,playedLayer,cursor);
  /** @type {readonly number[]|undefined} */ let current;
  /** @param {readonly number[]|undefined} peaks @param {number} fraction */
  function update(peaks,fraction) {
    const hidden=peaks===undefined;
    if(element.hidden!==hidden)element.hidden=hidden;
    // Metadata edits can produce a new immutable array with identical peaks.
    // Preserve the rendered geometry when the sample values have not changed.
    const changed=peaks!==current && (peaks===undefined||current===undefined||peaks.length!==current.length||peaks.some((peak,i)=>peak!==current?.[i]));
    current=peaks;
    if (changed) {
      base.replaceChildren();
      if (peaks) {
        const count=Math.min(80,peaks.length);
        base.setAttribute('viewBox','0 0 '+count*4+' 100');
        for (let i=0;i<count;i++) {
          let peak=0;
          for (let j=Math.floor(i*peaks.length/count);j<Math.floor((i+1)*peaks.length/count);j++) peak=Math.max(peak,peaks[j]??0);
          const height=Math.max(6,peak*94);
          const rect=doc.createElementNS(svgNamespace,'rect');
          rect.setAttribute('x',String(i*4+.65));rect.setAttribute('y',String((100-height)/2));
          rect.setAttribute('width','2.7');rect.setAttribute('height',String(height));rect.setAttribute('rx','1.35');
          base.append(rect);
        }
      }
      const clone=base.cloneNode(true);
      playedLayer.replaceChildren(clone);
    }
    const percent=Math.max(0,Math.min(1,fraction))*100;
    const position=percent+'%';
    if(element.style.getPropertyValue('--_audio-progress')!==position)element.style.setProperty('--_audio-progress',position);
    if(cursor.hidden!==(percent===0))cursor.hidden=percent===0;
  }
  return {element,update};
}
