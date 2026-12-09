Shader "AniRig/Part"
{
    Properties
    {
        _MainTex ("Texture", 2D) = "white" {}
        _Alpha ("Alpha", Range(0, 1)) = 1.0
        _Blush ("Blush", Range(0, 1)) = 0.0
        _BlushL ("Blush Left UV", Vector) = (0.3, 0.4, 0, 0)
        _BlushR ("Blush Right UV", Vector) = (0.7, 0.4, 0, 0)
        _BlushRad ("Blush Radius", Vector) = (0.16, 0.085, 0, 0)
        _StencilRef ("Stencil Ref", Int) = 0
        _StencilComp ("Stencil Comp", Int) = 8
        _StencilPass ("Stencil Pass", Int) = 0
    }
    SubShader
    {
        Tags { "Queue"="Transparent" "RenderType"="Transparent" "IgnoreProjector"="True" }
        Cull Off
        ZWrite Off
        Blend SrcAlpha OneMinusSrcAlpha

        Stencil
        {
            Ref [_StencilRef]
            Comp [_StencilComp]
            Pass [_StencilPass]
        }

        Pass
        {
            CGPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "UnityCG.cginc"

            struct appdata
            {
                float4 vertex : POSITION;
                float2 uv : TEXCOORD0;
            };

            struct v2f
            {
                float4 vertex : SV_POSITION;
                float2 uv : TEXCOORD0;
            };

            sampler2D _MainTex;
            float _Alpha;
            float _Blush;
            float4 _BlushL;
            float4 _BlushR;
            float4 _BlushRad;

            v2f vert(appdata v)
            {
                v2f o;
                o.vertex = UnityObjectToClipPos(v.vertex);
                o.uv = v.uv;
                return o;
            }

            fixed4 frag(v2f i) : SV_Target
            {
                fixed4 c = tex2D(_MainTex, i.uv);
                clip(c.a - 0.01);
                if (_Blush > 0.001)
                {
                    float2 dL = (i.uv - _BlushL.xy) / max(_BlushRad.xy, float2(0.001, 0.001));
                    float2 dR = (i.uv - _BlushR.xy) / max(_BlushRad.xy, float2(0.001, 0.001));
                    float b = exp(-dot(dL, dL) * 1.9) + exp(-dot(dR, dR) * 1.9);
                    c.rgb = lerp(c.rgb, fixed3(0.98, 0.42, 0.50), saturate(b * _Blush * 0.55));
                }
                c.a *= _Alpha;
                return c;
            }
            ENDCG
        }
    }
}
