const imageSize = 224;
const patchSize = 14;
const grid = imageSize / patchSize;
const patchCount = grid * grid;
const modelId = "onnx-community/dinov2-small-ONNX";
let engine;

function loadEngine() {
  engine ??= (async () => {
    const {AutoModel, Tensor, env} = await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.2/dist/transformers.min.js");
    env.allowLocalModels = false;
    env.backends.onnx.wasm.numThreads = 1;
    const model = await AutoModel.from_pretrained(modelId,{device:"wasm",dtype:"q8",revision:"08c606e3123472a388efa59181b677d428f69bbd"});
    return {model,Tensor};
  })().catch(error => {
    engine = null;
    throw error;
  });
  return engine;
}

function prepare(frame) {
  const original = document.createElement("canvas");
  original.width = frame.width;
  original.height = frame.height;
  original.getContext("2d").putImageData(frame,0,0);

  const square = document.createElement("canvas");
  square.width = square.height = imageSize;
  const context = square.getContext("2d",{willReadFrequently:true});
  const scale = imageSize / Math.max(frame.width,frame.height);
  const width = Math.max(1,Math.round(frame.width*scale));
  const height = Math.max(1,Math.round(frame.height*scale));
  const left = Math.floor((imageSize-width)/2), top = Math.floor((imageSize-height)/2);
  context.fillStyle = "rgb(124,116,104)";
  context.fillRect(0,0,imageSize,imageSize);
  context.drawImage(original,left,top,width,height);

  const rgba = context.getImageData(0,0,imageSize,imageSize).data;
  const pixels = imageSize*imageSize;
  const data = new Float32Array(3*pixels);
  const means = [.485,.456,.406], deviations = [.229,.224,.225];
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < pixels; i++) data[c*pixels+i] = (rgba[4*i+c]/255-means[c])/deviations[c];
  }

  const points = [];
  for (let index = 0; index < patchCount; index++) {
    const x = (index%grid+.5)*patchSize-left;
    const y = (Math.floor(index/grid)+.5)*patchSize-top;
    if (x < 5 || y < 5 || x > width-5 || y > height-5) continue;
    const point = {index,x:Math.min(frame.width-1,Math.floor(x*frame.width/width)),
      y:Math.min(frame.height-1,Math.floor(y*frame.height/height))};
    if (frame.data[4*(point.y*frame.width+point.x)+3] >= 230) points.push(point);
  }
  return {data,points};
}

function embeddings(hidden, points) {
  const [batch,tokens,channels] = hidden.dims;
  if (batch !== 1 || tokens !== patchCount+1 || !channels) {
    throw new Error("DINOv2 returned an unexpected patch layout.");
  }
  return points.map(point => {
    // Token zero represents the whole image. The remaining tokens are the patch grid.
    const start = (point.index+1)*channels;
    const vector = hidden.data.slice(start,start+channels);
    const norm = Math.sqrt(vector.reduce((sum,value)=>sum+value*value,0)) || 1;
    for (let i = 0; i < vector.length; i++) vector[i] /= norm;
    return {...point,vector};
  });
}

function dot(a,b) {
  let score = 0;
  for (let i = 0; i < a.length; i++) score += a[i]*b[i];
  return score;
}

export function choosePairs(source, target, limit) {
  const matches = target.map(()=>({index:-1,score:-Infinity}));
  const candidates = source.map((shot,index) => {
    let best = -Infinity, second = -Infinity, refIndex = -1;
    target.forEach((ref,j) => {
      const score = dot(shot.vector,ref.vector);
      if (score > matches[j].score) matches[j] = {index,score};
      if (score > best) {
        second = best;
        best = score;
        refIndex = j;
      } else if (score > second) second = score;
    });
    return {shot,index,refIndex,best,margin:best-second};
  }).filter(({index,refIndex,best,margin}) =>
    refIndex !== -1 && matches[refIndex].index === index && best >= .55 && margin >= .015
  ).sort((a,b)=>b.best-a.best);

  const pairs = [];
  const near = (a,b) => Math.hypot(a.index%grid-b.index%grid,
    Math.floor(a.index/grid)-Math.floor(b.index/grid)) < 3;
  for (const {shot,refIndex} of candidates) {
    const ref = target[refIndex];
    if (pairs.some(pair=>near(pair.shot,shot) || near(pair.ref,ref))) continue;
    pairs.push({shot,ref});
    if (pairs.length >= limit) break;
  }
  return pairs.map(({shot,ref})=>({shot:{x:shot.x,y:shot.y},ref:{x:ref.x,y:ref.y}}));
}

export async function suggestRegions(source, reference, limit, onProgress) {
  onProgress("Loading DINOv2. The first run downloads about 24 MB of model weights.");
  const {model,Tensor} = await loadEngine();
  async function features(frame) {
    const {data,points} = prepare(frame);
    const {last_hidden_state} = await model({pixel_values:new Tensor("float32",data,[1,3,imageSize,imageSize])});
    return embeddings(last_hidden_state,points);
  }
  onProgress("Comparing image regions on this device…");
  const shot = await features(source);
  const target = await features(reference);
  return choosePairs(shot,target,limit);
}
