"use strict";
(() => {
  const el = id => document.getElementById(id);
  const sourceCanvas = el("original"), resultCanvas = el("graded");
  const comparison = el("comparison"), splitControl = el("split");
  const premiereHost = window.uxpHost;
  const basicMode = () => premiereHost && el("premiereMode").value === "basic";
  let basicModel = null, appliedCapture = null, applying = false;
  const shot = {url:null, media:null, stats:null, name:""};
  const ref = {url:null, media:null, stats:null, name:""};
  let pixels = null, table = null, photoModel = null, pending = false;
  const photoMode = () => el("workflow").value === "photo";
  const regionsEnabled = () => !premiereHost && !photoMode();
  const regionMode = () => regionsEnabled() && el("matchMode").value === "regions";
  const pairs = [];
  let pendingPoint = null;
  let suggestions = [];
  let aiRun = null;
  let aiStatus = "";
  const limitPairs = 6;
  const pickers = [
    {canvas:el("shotRegions"),side:shot,key:"shot",cursor:null},
    {canvas:el("refRegions"),side:ref,key:"ref",cursor:null}
  ];
  const canCompare = () => Boolean(pixels && (table || photoModel || basicModel));
  const isVideo = media => media instanceof HTMLVideoElement;
  const pct = id => Number(el(id).value)/100;
  const timeLabel = t => Math.floor(t/60)+"m "+(t%60).toFixed(2)+"s";

  function draw(media, canvas, limit) {
    const width = media.videoWidth || media.naturalWidth || media.width;
    const height = media.videoHeight || media.naturalHeight || media.height;
    if (!width || !height) throw new Error("This file has no readable frame.");
    const scale = Math.min(1, limit/Math.max(width,height));
    canvas.width = Math.max(1,Math.round(width*scale));
    canvas.height = Math.max(1,Math.round(height*scale));
    const ctx = canvas.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(media,0,0,canvas.width,canvas.height);
    return ctx;
  }
  function sample(side) {
    const canvas = document.createElement("canvas");
    const ctx = draw(side.media, canvas, 384);
    side.frame = ctx.getImageData(0,0,canvas.width,canvas.height);
    const bytes = side.frame.data;
    side.stats = Grade.analyze(bytes);
    side.bytes = bytes;
  }
  function fitViewer() {
    if (!pixels) return;
    const viewer = el("viewer");
    const ratio = Math.min((viewer.clientWidth-2)/pixels.width,(viewer.clientHeight-2)/pixels.height);
    el("comparison").style.width = pixels.width*ratio+"px";
    el("comparison").style.height = pixels.height*ratio+"px";
  }
  function updateSplit() {
    const split = canCompare() ? Number(splitControl.value) : 100;
    sourceCanvas.style.clipPath = "inset(0 "+(100-split)+"% 0 0)";
    el("divider").style.left = split+"%";
    el("divider").hidden = !canCompare() || split === 0 || split === 100;
  }
  function render() {
    pending = false;
    if (!pixels) return;
    const ctx = resultCanvas.getContext("2d");
    if (canCompare()) {
      const image = ctx.createImageData(pixels.width,pixels.height);
      if (basicModel) {
        const s = BasicCorrection.scaled(basicModel,pct("strength"));
        BasicCorrection.preview(s,pixels.data,image.data);
        el("basicNumbers").textContent = Object.entries(s).map(([k,v])=>k+" "+v).join(" · ");
      } else if (photoModel) Lightroom.preview(Lightroom.atStrength(photoModel,pct("strength")),pixels.data,image.data);
      else Grade.preview(table,pixels.data,image.data,pct("strength"));
      ctx.putImageData(image,0,0);
    } else {
      ctx.putImageData(pixels,0,0);
    }
    updateSplit();
  }
  function scheduleRender() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(render);
  }
  function drawPicker(picker) {
    const {canvas,side,key,cursor} = picker;
    if (!side.frame) return;
    canvas.width = side.frame.width;
    canvas.height = side.frame.height;
    const ctx = canvas.getContext("2d");
    ctx.putImageData(side.frame,0,0);
    const radius = Grade.regionRadius(side.frame);
    function marker(point, label, color) {
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#151719";
      ctx.strokeRect(point.x-radius,point.y-radius,radius*2,radius*2);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = color;
      ctx.strokeRect(point.x-radius,point.y-radius,radius*2,radius*2);
      ctx.font = "bold 13px sans-serif";
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.lineWidth = 3;
      ctx.strokeText(label,point.x,point.y);
      ctx.fillStyle = color;
      ctx.fillText(label,point.x,point.y);
    }
    pairs.forEach((pair,index) => marker(pair[key],String(index+1),"#c8eb94"));
    suggestions.forEach((pair,index) => marker(pair[key],"AI "+(index+1),"#bac1f0"));
    if (key === "shot" && pendingPoint) marker(pendingPoint,String(pairs.length+1),"#fff");
    if (cursor && canvas === document.activeElement) marker(cursor,"+","#bac1f0");
  }
  function updateRegions() {
    const visible = regionMode() && shot.frame && ref.frame;
    el("matchModeLabel").hidden = !regionsEnabled();
    el("regionPanel").hidden = !visible;
    if (!visible) return;
    el("suggestRegions").disabled = Boolean(aiRun) || pairs.length >= limitPairs;
    el("useSuggestions").hidden = suggestions.length === 0;
    el("dismissSuggestions").hidden = suggestions.length === 0;
    el("regionAiStatus").textContent = aiStatus;
    el("undoRegion").disabled = !pendingPoint && !pairs.length;
    el("clearRegions").disabled = el("undoRegion").disabled;
    const hint = pendingPoint ? "Select the corresponding area in the reference photo." :
      pairs.length === limitPairs ? "Six pairs selected. Undo or clear pairs to replace them." :
        "Select an area in the source frame, then the comparable area in the reference. Pair similar surfaces, such as road with road.";
    el("regionHint").textContent = pairs.length ? pairs.length+" paired · "+hint : hint;
    pickers.forEach(drawPicker);
  }
  function selectPoint(picker,point) {
    if (!regionMode() || !shot.frame || !ref.frame || pairs.length >= limitPairs) return;
    clearSuggestions();
    if (picker.key === "shot") pendingPoint = point;
    else if (pendingPoint) {
      try {
        pairs.push(fitPair({shot:pendingPoint,ref:point}));
      } catch (error) {
        el("regionHint").textContent = error.message+" Select another region.";
        return;
      }
      pendingPoint = null;
    } else {
      el("regionHint").textContent = "Choose the source region first.";
      return;
    }
    rebuild();
  }
  for (const picker of pickers) {
    const {canvas} = picker;
    canvas.onclick = event => {
      const rect = canvas.getBoundingClientRect();
      selectPoint(picker,{
        x:Math.min(canvas.width-1,Math.floor((event.clientX-rect.left)*canvas.width/rect.width)),
        y:Math.min(canvas.height-1,Math.floor((event.clientY-rect.top)*canvas.height/rect.height))
      });
    };
    canvas.onfocus = () => {
      picker.cursor ??= {x:Math.floor(canvas.width/2),y:Math.floor(canvas.height/2)};
      drawPicker(picker);
    };
    canvas.onblur = () => drawPicker(picker);
    canvas.onkeydown = event => {
      const directions = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectPoint(picker,picker.cursor ? {...picker.cursor} : {x:Math.floor(canvas.width/2),y:Math.floor(canvas.height/2)});
      } else if (Object.hasOwn(directions,event.key)) {
        event.preventDefault();
        const [x,y] = directions[event.key];
        picker.cursor ??= {x:Math.floor(canvas.width/2),y:Math.floor(canvas.height/2)};
        const step = event.shiftKey ? 15 : 4;
        picker.cursor.x = Math.max(0,Math.min(canvas.width-1,picker.cursor.x+x*step));
        picker.cursor.y = Math.max(0,Math.min(canvas.height-1,picker.cursor.y+y*step));
        drawPicker(picker);
      }
    };
  }
  function fitPair(pair) {
    const source = Grade.analyzeRegions(shot.frame,[pair.shot]);
    const target = Grade.analyzeRegions(ref.frame,[pair.ref]);
    return {...pair,table:Grade.build(source,target,true)};
  }
  function clearSuggestions() {
    aiRun = null;
    suggestions = [];
    aiStatus = "";
  }
  function resetRegions() {
    clearSuggestions();
    pairs.length = 0;
    pendingPoint = null;
    for (const picker of pickers) picker.cursor = null;
  }
  el("matchMode").onchange = () => {
    clearSuggestions();
    rebuild();
  };
  el("suggestRegions").onclick = async () => {
    if (aiRun || !regionMode() || !shot.frame || !ref.frame || pairs.length >= limitPairs) return;
    const run = {};
    const source = shot.frame, reference = ref.frame;
    suggestions = [];
    aiRun = run;
    aiStatus = "Loading AI matcher…";
    updateRegions();
    try {
      const {suggestRegions} = await import("./region-ai.mjs");
      if (aiRun !== run) return;
      const candidates = await suggestRegions(source,reference,limitPairs,message => {
        if (aiRun !== run) return;
        aiStatus = message;
        updateRegions();
      });
      if (aiRun !== run) return;
      const near = (a,b,frame) => Math.hypot(a.x-b.x,a.y-b.y) < 2*Grade.regionRadius(frame);
      suggestions = candidates.filter(candidate => !pairs.some(pair =>
        near(pair.shot,candidate.shot,source) || near(pair.ref,candidate.ref,reference)
      )).slice(0,limitPairs-pairs.length);
      aiStatus = suggestions.length ?
        "Review the numbered AI suggestions. Use them as a group, or dismiss them and pick your own." :
        "No new confident matches found. Pick comparable areas manually.";
    } catch (error) {
      if (aiRun === run) {
        console.warn("Stillmatch region matcher:",error);
        aiStatus = location.protocol === "file:" ?
          "AI needs Stillmatch opened from a website or localhost. Manual pairing is available here." :
          "The AI model could not run. Check your connection and try again, or pair regions manually.";
      }
    } finally {
      if (aiRun === run) {
        aiRun = null;
        updateRegions();
      }
    }
  };
  el("useSuggestions").onclick = () => {
    if (!regionMode() || !suggestions.length) return;
    let added = 0;
    for (const pair of suggestions) {
      try {
        pairs.push(fitPair(pair));
        added++;
      } catch (error) {
        console.warn("Skipping an unusable suggested region:",error);
      }
    }
    clearSuggestions();
    pendingPoint = null;
    aiStatus = added ? added+" AI pair(s) added. Undo to remove pairs from the end." :
      "The suggested regions had no usable pixels. Pick areas manually.";
    rebuild();
  };
  el("dismissSuggestions").onclick = () => {
    clearSuggestions();
    updateRegions();
  };
  el("undoRegion").onclick = () => {
    clearSuggestions();
    if (pendingPoint) pendingPoint = null;
    else pairs.pop();
    rebuild();
  };
  el("clearRegions").onclick = () => {
    resetRegions();
    rebuild();
  };
  function regionTable() {
    if (!pairs.length) return null;
    const result = new Float32Array(pairs[0].table.length);
    for (const pair of pairs) {
      for (let i = 0; i < result.length; i++) result[i] += pair.table[i]/pairs.length;
    }
    return result;
  }
  function rebuild() {
    basicModel = basicMode() && shot.stats && ref.stats ? BasicCorrection.fit(shot.stats,ref.stats) : null;
    table = regionMode() ? regionTable() : !photoMode() && !basicMode() && shot.stats && ref.stats ? Grade.build(shot.stats,ref.stats) : null;
    photoModel = photoMode() && ref.bytes ? Lightroom.fit(shot.bytes,ref.bytes) : null;
    comparison.classList.toggle("draggable", canCompare());
    splitControl.disabled = !canCompare();
    el("strength").disabled = !(table || photoModel || basicModel);
    el("export").disabled = !(table || photoModel);
    el("export").hidden = Boolean(basicMode());
    el("applyBasic").hidden = !basicMode();
    el("applyBasic").disabled = !basicModel || applying || appliedCapture === shot.captureId;
    el("basicValues").hidden = !basicModel;
    let status = table ? "Ready to export · 33-point 3D LUT" : "Select both inputs to build your LUT.";
    if (regionMode() && shot.frame && ref.frame) {
      status = table ? "Ready to export · LUT fitted to "+pairs.length+" paired region(s)." : "Add a region pair to build your LUT.";
    }
    if (basicMode()) status = basicModel ? "Estimated Lumetri preview. Apply to see Premiere’s render." : "Capture the shot and choose a reference to calculate Basic Correction.";
    if (basicModel && appliedCapture === shot.captureId) status = "Correction applied. Capture a fresh frame to calculate another adjustment.";
    if (photoMode()) {
      status = "Choose a reference image to create a preset.";
      if (photoModel) status = shot.bytes ? "Preset fitted to your photo. Preview is approximate." : "Preset estimated from the reference. Add a photo for a closer match.";
    }
    el("status").textContent = status;
    updateRegions();
    updateSplit();
    scheduleRender();
  }
  function matchFrame() {
    sample(shot);
    resetRegions();
    if (isVideo(shot.media)) el("sampleTime").textContent = "Matched at "+timeLabel(shot.media.currentTime);
    rebuild();
  }
  function showFrame() {
    const ctx = draw(shot.media,sourceCanvas,960);
    pixels = ctx.getImageData(0,0,sourceCanvas.width,sourceCanvas.height);
    resultCanvas.width = pixels.width;
    resultCanvas.height = pixels.height;
    el("comparison").hidden = false;
    el("shotEmpty").hidden = true;
    el("shotInfo").textContent = shot.name;
    fitViewer();
    if (isVideo(shot.media)) {
      el("timeText").textContent = timeLabel(shot.media.currentTime);
      el("time").value = shot.media.currentTime;
      el("useFrame").disabled = false;
    }
    if (!shot.stats) matchFrame();
    else scheduleRender();
  }

  function clear(side) {
    const old = side.media;
    side.media = null;
    if (isVideo(old)) { old.removeAttribute("src"); old.load(); }
    if (side.url) URL.revokeObjectURL(side.url);
    side.url = null;
    side.stats = null;
    side.bytes = null;
    side.frame = null;
    resetRegions();
    if (side === shot) {
      pixels = null;
      el("transport").hidden = true;
      el("comparison").hidden = true;
      el("shotEmpty").hidden = false;
      el("sampleTime").textContent = "";
    } else {
      el("reference").hidden = true;
      el("refEmpty").hidden = false;
    }
    rebuild();
  }
  function load(side, file) {
    if (!file) return;
    clear(side);
    side.name = file.name;
    const info = el(side === shot ? "shotInfo" : "refInfo");
    info.textContent = "Opening "+file.name+"…";
    const video = side === shot && (file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv|avi|mxf|braw|mts|m2ts)$/i.test(file.name));
    const media = video ? document.createElement("video") : new Image();
    side.media = media;
    side.url = URL.createObjectURL(file);
    const fail = message => {
      if (side.media !== media) return;
      clear(side);
      info.textContent = message;
    };
    media.onerror = () => fail(video ? "This video could not be decoded. Export a PNG frame from Resolve and choose it here." : "This image could not be read. Try a PNG or JPEG.");
    const ready = () => {
      if (side.media !== media || (video && media.seeking)) return;
      try {
        if (side === shot) showFrame();
        else {
          sample(ref);
          draw(media,el("reference"),640);
          el("refEmpty").hidden = true;
          el("reference").hidden = false;
          info.textContent = file.name;
          rebuild();
        }
      } catch (err) { fail(err.message); }
    };
    if (video) {
      media.preload = "auto";
      media.muted = true;
      media.onloadedmetadata = () => {
        if (side.media !== media) return;
        if (!media.videoWidth || !Number.isFinite(media.duration) || media.duration <= 0) {
          fail("A seekable video is required. Choose a PNG frame exported from Resolve.");
          return;
        }
        el("time").max = Math.max(0,media.duration-0.001);
        el("time").value = 0;
        el("timeText").textContent = timeLabel(0);
        el("useFrame").disabled = true;
        el("transport").hidden = false;
      };
      media.onloadeddata = ready;
      media.onseeked = ready;
    } else media.onload = ready;
    media.src = side.url;
  }
  for (const [id,side] of [["shotFile",shot],["refFile",ref]]) {
    el(id).addEventListener("change", e => {
      const file = e.target.files[0];
      e.target.value = "";
      load(side,file);
    });
  }
  el("time").oninput = () => {
    const video = shot.media;
    if (!isVideo(video)) return;
    const t = Number(el("time").value);
    el("timeText").textContent = timeLabel(t);
    if (video.currentTime === t && !video.seeking) return;
    el("useFrame").disabled = true;
    video.currentTime = t;
  };
  el("useFrame").onclick = matchFrame;
  splitControl.oninput = updateSplit;
  function moveDivider(event) {
    const frame = comparison.getBoundingClientRect();
    if (!canCompare() || !frame.width) return;
    const fraction = Math.max(0, Math.min(1, (event.clientX-frame.left)/frame.width));
    splitControl.value = fraction*100;
    updateSplit();
  }
  let dragPointer = null;
  comparison.onpointerdown = event => {
    if (!canCompare() || !event.isPrimary || event.button !== 0 || dragPointer !== null) return;
    dragPointer = event.pointerId;
    comparison.setPointerCapture(event.pointerId);
    moveDivider(event);
  };
  window.addEventListener("pointermove", event => {
    if (event.pointerId !== dragPointer) return;
    if (event.buttons & 1) moveDivider(event);
    else dragPointer = null;
  });
  window.addEventListener("pointerup", event => {
    if (event.pointerId !== dragPointer) return;
    moveDivider(event);
    dragPointer = null;
  });
  window.addEventListener("pointercancel", event => {
    if (event.pointerId === dragPointer) dragPointer = null;
  });
  window.addEventListener("blur", () => { dragPointer = null; });
  el("strength").oninput = () => {
    el("strengthText").textContent = el("strength").value+"%";
    scheduleRender();
  };
  el("export").onclick = async () => {
    if (!table && !photoModel) return;
    const stem = name => name.replace(/\.[^.]+$/,"").replace(/[^\p{L}\p{N}_-]+/gu,"-").slice(0,50) || "still";
    const link = document.createElement("a");
    const name = (shot.bytes ? stem(shot.name)+"-to-" : "")+stem(ref.name)+(regionMode() ? "-regions" : "")+"-"+el("strength").value+"pct";
    link.download = name+(photoModel ? ".xmp" : ".cube");
    const content = photoModel ? Lightroom.xmp(Lightroom.atStrength(photoModel,pct("strength")),name) : Grade.cube(table,pct("strength"));
    if (premiereHost) {
      try {
        const saved = await hostRequest("save",{name:link.download,content});
        if (saved) el("status").textContent = "Saved "+saved.name+". Select your clip, then choose Lumetri Color → Creative → Look → Browse.";
      } catch (error) { el("status").textContent = error.message; }
      return;
    }
    const url = URL.createObjectURL(new Blob([content],{type:photoModel ? "application/rdf+xml" : "text/plain"}));
    link.href = url;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url),30000);
    el("status").textContent = "Exported "+link.download;
  };
  const clipTypes = el("shotFile").accept;
  function updateWorkflow() {
    clearSuggestions();
    const photo = photoMode();
    el("intro").textContent = photo ? "Create a photo preset from a reference look. Add your own photo to fine-tune the match." : "Match a shot to a reference still and export a 3D LUT.";
    el("shotFile").accept = photo ? "image/*" : clipTypes;
    el("shotLabel").textContent = photo ? "Choose photo" : "Choose clip or still";
    el("shotEmpty").textContent = photo ? "Add a photo to preview the preset" : "Choose a video or an exported frame";
    if (!shot.media) el("shotInfo").textContent = photo ? "Optional source photo" : "No shot selected";
    el("previewTitle").textContent = photo ? "Photo preview" : "Shot preview";
    el("exportLabel").textContent = photo ? "Export Lightroom preset (.xmp)" : "Export .cube LUT";
    el("resolveHelp").hidden = photo;
    el("photoHelp").hidden = !photo;
    rebuild();
  }
  el("workflow").onchange = updateWorkflow;
  updateWorkflow();
  let hostRequestId = 0;
  const replies = new Map();
  function hostRequest(command, args = {}) {
    const id = ++hostRequestId;
    return new Promise((resolve,reject) => {
      replies.set(id,{resolve,reject});
      try { premiereHost.postMessage({channel:"stillmatch-request",id,command,...args}); }
      catch (error) { replies.delete(id); reject(error); }
    });
  }
  if (premiereHost) {
    window.addEventListener("message", event => {
      const msg = event.data;
      if (msg?.channel !== "stillmatch-result" || !replies.has(msg.id)) return;
      const pending = replies.get(msg.id);
      replies.delete(msg.id);
      if (msg.error) pending.reject(new Error(msg.error));
      else pending.resolve(msg.result);
    });
    document.querySelector(".workflow").hidden = true;
    el("resolveHelp").hidden = true;
    el("premiereHelp").hidden = false;
    el("premiereModeLabel").hidden = false;
    el("premiereMode").onchange = rebuild;
    el("applyBasic").onclick = async () => {
      if (!basicModel || applying || appliedCapture === shot.captureId) return;
      const captureId = shot.captureId;
      applying = true;
      el("applyBasic").disabled = true;
      try {
        const settings = BasicCorrection.scaled(basicModel,pct("strength"));
        const result = await hostRequest("applyBasic",{settings,captureId});
        if (result.applied) appliedCapture = captureId;
        el("status").textContent = result.message;
      } catch (error) { el("status").textContent = error.message; }
      finally {
        applying = false;
        el("applyBasic").disabled = !basicModel || appliedCapture === shot.captureId;
      }
    };
    el("intro").textContent = "Match a timeline frame to a reference image and apply editable corrections to your clip.";
    el("shotEmpty").textContent = "Place the playhead on a shot, then capture the frame";
    for (const [id,command,side,picker] of [
      ["capture","capture",shot,"shotFile"],["pickReference","reference",ref,"refFile"]
    ]) {
      el(picker).parentElement.hidden = true;
      const button = el(id);
      button.hidden = false;
      button.onclick = async () => {
        button.disabled = true;
        try {
          const result = await hostRequest(command);
          if (!result) return;
          const bytes = Uint8Array.from(atob(result.data),ch => ch.charCodeAt(0));
          if (side === shot) shot.captureId = result.captureId;
          load(side,new File([bytes],result.name,{type:result.type}));
        } catch (error) { el("status").textContent = error.message; }
        finally { button.disabled = false; }
      };
    }
  }
  new ResizeObserver(fitViewer).observe(el("viewer"));
})();
