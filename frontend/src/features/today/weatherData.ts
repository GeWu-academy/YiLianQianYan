export interface City {name:string; area:string; latitude:number; longitude:number}
export interface Forecast {time:string; temperature:number; low:number; high:number; rain:number|null; code:number; at:number}
export interface Health {water:number; breaks:number; sleep:number|null}
export const emptyHealth:Health={water:0,breaks:0,sleep:null};
export const healthKey=(date:string)=>"yilian.today.health."+date;
export function readLocal<T>(key:string,fallback:T):T{
  try{return JSON.parse(localStorage.getItem(key)??"null")??fallback;}
  catch{return fallback;}
}

export function weatherLabel(code:number){
  if(code===0)return "晴";
  if(code===1)return "晴间多云";
  if(code===2)return "多云";
  if(code===3)return "阴";
  if([45,48].includes(code))return "雾";
  if([56,57,66,67].includes(code))return "冻雨";
  if([51,53,55].includes(code))return "毛毛雨";
  if([61,63,65].includes(code))return "雨";
  if([80,81,82].includes(code))return "阵雨";
  if([71,73,75,77,85,86].includes(code))return "雪";
  if([95,96,99].includes(code))return "雷雨";
  return "天气";
}
async function lookup(url:URL,signal:AbortSignal){
  const response=await fetch(url,{signal,credentials:"omit",referrerPolicy:"no-referrer"});
  if(!response.ok)throw new Error("天气服务暂时不可用");
  return response.json();
}
export async function cities(name:string,signal:AbortSignal):Promise<City[]>{
  const url=new URL("https://geocoding-api.open-meteo.com/v1/search");
  url.search=new URLSearchParams({name:name.trim(),count:"6",language:"zh"}).toString();
  const data=await lookup(url,signal);
  return (data.results??[]).map((r:City & {admin1?:string; country?:string})=>({
    name:r.name,area:[r.admin1,r.country].filter(Boolean).join(" · "),
    latitude:r.latitude,longitude:r.longitude,
  }));
}
interface Result{
  current:{temperature_2m:number;time:string;weather_code:number};
  daily:{temperature_2m_min:number[];temperature_2m_max:number[];precipitation_probability_max:(number|null)[]};
}
export function parseWeather({current,daily}:Result):Forecast{
  const low=daily.temperature_2m_min[0], high=daily.temperature_2m_max[0];
  if(![low,high,current.temperature_2m,current.weather_code].every(Number.isFinite)||!current.time)
    throw new Error("气象数据不完整");
  return {temperature:Math.round(current.temperature_2m),low:Math.round(low),high:Math.round(high),
    code:current.weather_code,time:current.time,rain:daily.precipitation_probability_max[0]??null,at:Date.now()};
}
export async function weather(city:City,signal:AbortSignal){
  const url=new URL("https://api.open-meteo.com/v1/forecast");
  url.search=new URLSearchParams({latitude:city.latitude.toFixed(2),longitude:city.longitude.toFixed(2),
    current:"temperature_2m,weather_code",daily:"temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    forecast_days:"1",timezone:"auto"}).toString();
  return parseWeather(await lookup(url,signal));
}
