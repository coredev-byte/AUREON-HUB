// Nome dito ou digitado na primeira conversa ("pode me chamar de gabriel") → "Gabriel".

export function extractName(said: string): string {
  let t = said.trim().replace(/[.!?,;:"“”]+/g, " ").replace(/\s+/g, " ").trim()
  const lead = /^(oi|olá|ola|bom dia|boa tarde|boa noite|então|entao|hum|é|e)\s+/i
  for (let i = 0; i < 3; i++) t = t.replace(lead, "")
  t = t.replace(/^(você |voce )?(pode )?(me )?(chama|chame|chamar)( de)?\s+/i, "")
    .replace(/^(o )?meu nome (é|e)\s+/i, "").replace(/^(eu )?(sou|me chamo)\s+(o |a )?/i, "").replace(/^(de )/i, "")
  const words = t.split(" ").filter((w) => /^[\p{L}'-]+$/u.test(w)).slice(0, 3)
  return words.map((w) => w.charAt(0).toLocaleUpperCase("pt-BR") + w.slice(1).toLocaleLowerCase("pt-BR")).join(" ").slice(0, 40)
}

