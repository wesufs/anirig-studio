# AniRig Studio

Sistema próprio e universal para gerar personagens 2D com **Nano Banana 3**, extrair camadas transparentes automaticamente e aplicar **movimentos e física automáticos em qualquer personagem** no seu jogo (**WebGL2** e **Unity C#**).

## Arquitetura

```mermaid
flowchart LR
  A["Nano Banana 3 (API Google GenAI ou Google Flow)"] --> B["pipeline/auto_rig.py (chroma-key + detector universal de olhos/boca/cabelo)"]
  B --> C["Bundle .anirig (character.json + parts/*.png)"]
  C --> D["web/sdk (AniRigEngine + AutoMotionController)"]
  C --> E["unity/AniRig (AniRigCharacter.cs + AniRigPart.shader)"]
```

## 1. Abrir o Estúdio Web agora (com a Tifa já incluída)

```bash
python3 -m http.server 8090
# Abra http://127.0.0.1:8090/web/studio/index.html
```

## 2. Adicionar qualquer novo personagem

### Modo A: via Google Flow (0 créditos)
```bash
python3 pipeline/nb3_generator.py --character heroi --desc "jovem espadachim anime de jaqueta azul e olhos dourados" --mode flow
# Salve as 8 imagens em characters/heroi/raw_flow/ e rode:
python3 pipeline/auto_rig.py --character heroi --name "Herói"
```

### Modo B: via API oficial do Google GenAI (1 clique automático)
```bash
export GEMINI_API_KEY="sua-chave"
python3 pipeline/nb3_generator.py --character heroi --desc "jovem espadachim anime de jaqueta azul e olhos dourados" --mode api
python3 pipeline/auto_rig.py --character heroi --name "Herói"
```

Depois, adicione a entrada em `characters/registry.json` para aparecer no seletor do Estúdio.

## 3. Usar no seu jogo

### Web (TypeScript / JavaScript)
```js
import { AniRigEngine } from "./web/sdk/AniRigEngine.js";
import { AutoMotionController } from "./web/sdk/AutoMotionController.js";

const engine = new AniRigEngine(canvas);
await engine.loadCharacter("./characters/tifa/character.json");
const rig = new AutoMotionController(engine);

rig.setExpression("battle");
rig.play("attack"); // "attack" | "hit" | "victory" | "talk" | "nod" | "head_tilt" | "wind" | "bounce"
```

### Unity (C#)
1. No Unity Package Manager, clique em **+ > Add package from disk...** e selecione `unity/AniRig/package.json`.
2. Copie a pasta `characters/tifa` (ou qualquer personagem) para `Assets/StreamingAssets/AniRig/tifa/`.
3. Adicione o componente `AniRigCharacter` em um GameObject e chame no código do jogo:
```csharp
character.SetExpression(AniRigExpression.Battle);
character.PlayMotion(AniRigMotion.Attack);
character.SetLookAt(new Vector2(0.4f, 0.1f));
```
