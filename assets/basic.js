"use strict";

// Fit an SDR approximation of Lumetri's nine Basic Correction controls.
// Premiere performs the final render using its own color pipeline.
const BasicCorrection = (() => {
  const neutral = {Temperature:0,Tint:0,Exposure:0,Contrast:0,Highlights:0,Shadows:0,Whites:0,Blacks:0,Saturation:100};
  const clamp = (v,min,max) => Math.min(max,Math.max(min,v));
  function tone(y, s) {
    const x = y*Math.pow(2,s.Exposure/2.2);
    const dark = 1-y;
    return x + (x-0.45)*s.Contrast/100
      + (s.Highlights*4*y*y*dark + s.Shadows*4*dark*dark*y
        + s.Whites*y**4 + s.Blacks*dark**4)/255;
  }
  function fit(source, target) {
    const s = {...neutral};
    const ys = source.quantiles.map(v => v/255);
    const goals = target.quantiles.map(v => v/255);
    // Regularize the fit because several tone sliders can lift the same pixels.
    const steps = {Exposure:0.5,Contrast:12,Highlights:16,Shadows:16,Whites:12,Blacks:12};
    function error() {
      let cost = 0;
      for (let i=0;i<ys.length;i++) cost += (tone(ys[i],s)-goals[i])**2;
      for (const k of Object.keys(steps)) cost += 0.00015*(s[k]/steps[k])**2;
      return cost;
    }
    let best = error();
    for (const scale of [1,0.5,0.25,0.125]) {
      for (let pass=0;pass<8;pass++) {
        let improved = false;
        for (const [key,step] of Object.entries(steps)) {
          const limit = key === "Exposure" ? 3 : 100;
          const start = s[key];
          let chosen = start;
          for (const direction of [-1,1]) {
            s[key] = clamp(start+direction*step*scale,-limit,limit);
            const cost = error();
            if (cost < best) { chosen=s[key]; best=cost; improved=true; }
          }
          s[key] = chosen;
        }
        if (!improved) break;
      }
    }
    const average = (stats,c) => stats.colors.slice(1,6).reduce((sum,band)=>sum+band[c],0)/5;
    const gain = clamp((average(target,2)+3)/(average(source,2)+3),0,2);
    const red = average(target,0)-gain*average(source,0);
    const blue = average(target,1)-gain*average(source,1);
    s.Temperature = clamp((red-blue)/1.4,-100,100);
    s.Tint = clamp((red+blue)/1.1,-100,100);
    s.Saturation = gain*100;
    return s;
  }
  function scaled(model,strength) {
    const out = {};
    for (const [key,start] of Object.entries(neutral)) {
      const value = start+strength*(model[key]-start);
      out[key] = key === "Exposure" ? Math.round(value*100)/100 : Math.round(value);
    }
    return out;
  }
  function preview(s,input,out) {
    const levels = Float32Array.from({length:256},(_,y)=>255*tone(y/255,s));
    const red = 0.7*s.Temperature+0.55*s.Tint, blue = -0.7*s.Temperature+0.55*s.Tint;
    const green = -(0.2126*red+0.0722*blue)/0.7152;
    for (let i=0;i<input.length;i+=4) {
      const y = 0.2126*input[i]+0.7152*input[i+1]+0.0722*input[i+2];
      const ix = Math.min(254,Math.floor(y));
      const l = levels[ix]+(y-ix)*(levels[ix+1]-levels[ix]);
      const gain = s.Saturation/100;
      out[i] = l+gain*(input[i]-y)+red;
      out[i+1] = l+gain*(input[i+1]-y)+green;
      out[i+2] = l+gain*(input[i+2]-y)+blue;
      out[i+3] = input[i+3];
    }
  }
  return {neutral,fit,scaled,preview};
})();
if (typeof module !== "undefined") module.exports = BasicCorrection;
