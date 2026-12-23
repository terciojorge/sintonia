package com.example.my_fire_iptv

import android.content.Context
import org.json.JSONObject

/**
 * Chaves de API (TMDB, OMDb, Wyzie e OpenSubtitles) guardadas pelo Android, fora do WebView.
 *
 * A interface web recebe os valores só para chamar os serviços; na tela da TV aparece apenas o
 * estado e os últimos caracteres ([mascarar]). Os valores nunca vão para o log.
 */
object ChavesApi {
    /** Nomes usados pela interface web e pelo formulário do celular. */
    val NOMES = listOf("tmdbKey", "omdbKey", "wyzieKey", "osKey")

    private const val PREFS = "chaves_api"
    private const val TAMANHO_MAXIMO = 200

    /** Chave aceita: de 4 a 200 letras, números, ponto, hífen ou sublinhado (sem espaços). */
    fun valida(chave: String): Boolean =
        chave.length in 4..TAMANHO_MAXIMO && chave.all { it.isLetterOrDigit() || it == '-' || it == '_' || it == '.' }

    /** Todas as chaves salvas, como JSON `{ tmdbKey: "...", ... }` (vazio quando não há). */
    fun lerTodas(contexto: Context): String {
        val prefs = contexto.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val json = JSONObject()
        NOMES.forEach { json.put(it, prefs.getString(it, "").orEmpty()) }
        return json.toString()
    }

    /**
     * Aplica só os campos presentes em [json]. Valor vazio apaga a chave.
     * @return `false` se algum valor for inválido; nesse caso nada é gravado.
     */
    fun gravar(contexto: Context, json: String): Boolean {
        val dados = try { JSONObject(json) } catch (e: Exception) { return false }
        val mudancas = NOMES.filter { dados.has(it) }.associateWith { dados.optString(it).trim() }
        if (mudancas.values.any { it.isNotEmpty() && !valida(it) }) return false
        val editor = contexto.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        mudancas.forEach { (nome, valor) -> if (valor.isEmpty()) editor.remove(nome) else editor.putString(nome, valor) }
        editor.apply()
        return true
    }

    /** "Salva · ••••abcd": o bastante para reconhecer a chave sem mostrá-la. */
    fun mascarar(chave: String): String = when {
        chave.isEmpty() -> "Não Informada"
        chave.length <= 4 -> "Salva"
        else -> "Salva · ••••" + chave.takeLast(4)
    }

    /** Estado mascarado de cada chave, para a página do celular. */
    fun estadoMascarado(contexto: Context): Map<String, String> {
        val prefs = contexto.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return NOMES.associateWith { mascarar(prefs.getString(it, "").orEmpty()) }
    }
}
