// Normalize math delimiters before GFM can turn the underscores in a formula
// into emphasis. The conversation, copy, and export still use the original text.
const tokens = /(^[ \t]{0,3}(\x60{3,}|~{3,})[^\n]*(?:\n[\s\S]*?^[ \t]{0,3}\2[ \t]*(?=\n|$)|[\s\S]*$))|(\x60+)[^\n]*?\3|^ {4}[^\n]*|!?\[[^\]\n]*\]\([^\n)]*\)|\\\$|\\\[[\s\S]*?\\\]|\\\([^\n]*?\\\)|\$\$[\s\S]*?\$\$|(?<!\$)\$(?![\s$])(?:\\\$|[^\n$])*?(?<!\s)\$(?![\d$])/gm;

export function mathMarkdown(text:string) {
  if (!text.includes("$")&&!text.includes("\\(")&&!text.includes("\\["))return text;
  return text.replace(tokens,value=>{
    const display=value.startsWith("$$")||value.startsWith("\\[");
    const parens=value.startsWith("\\(");
    if(!display&&!parens&&!value.startsWith("$"))return value;
    const size=display||parens?2:1;
    const body=value.slice(size,-size).trim();
    if(!body)return value;
    // Single currency symbols and ranges such as "$5 到 $10" are prose.
    if(display)return "\n\n$$\n"+body+"\n$$\n\n";
    return "$$"+body+"$$";
  });
}
