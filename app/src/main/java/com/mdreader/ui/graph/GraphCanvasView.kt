package com.mdreader.ui.graph

import android.content.Context
import android.graphics.*
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import androidx.core.content.ContextCompat
import com.mdreader.R

/**
 * 知识图谱 Canvas 视图 - 纯手绘节点和边，无第三方依赖
 */
class GraphCanvasView @JvmOverloads constructor(
    context: Context, attrs: AttributeSet? = null
) : View(context, attrs) {

    data class Node(
        val id: String,
        val x: Float,
        val y: Float,
        val radius: Float,
        val color: Int,
        val label: String
    )

    data class Edge(
        val from: Node,
        val to: Node
    )

    var nodes: List<Node> = emptyList()
    var edges: List<Edge> = emptyList()

    data class LinkEdge(
        val source: String,
        val target: String,
        val blockId: String?
    )

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val edgePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = ContextCompat.getColor(context, android.R.color.darker_gray)
        strokeWidth = 2f
        style = Paint.Style.STROKE
    }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textSize = 14f
        color = Color.BLACK
    }

    private var selectedNode: Node? = null

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)

        // 画边
        for (edge in edges) {
            canvas.drawLine(
                edge.from.x, edge.from.y,
                edge.to.x, edge.to.y,
                edgePaint
            )
        }

        // 画节点
        for (node in nodes) {
            paint.color = node.color
            paint.style = Paint.Style.FILL
            canvas.drawCircle(node.x, node.y, node.radius, paint)

            // 选中高亮
            if (node == selectedNode) {
                paint.style = Paint.Style.STROKE
                paint.strokeWidth = 4f
                paint.color = Color.RED
                canvas.drawCircle(node.x, node.y, node.radius + 4, paint)
            }

            // 画标签
            paint.style = Paint.Style.FILL
            paint.color = Color.WHITE
            val fontSize = 10f
            textPaint.textSize = fontSize
            val bounds = Rect()
            textPaint.getTextBounds(node.label, 0, node.label.length, bounds)
            canvas.drawText(
                node.label,
                node.x - bounds.width() / 2f,
                node.y + node.radius + fontSize + 2,
                textPaint
            )
        }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (event.action == MotionEvent.ACTION_DOWN) {
            for (node in nodes) {
                val dx = event.x - node.x
                val dy = event.y - node.y
                if (dx * dx + dy * dy <= node.radius * node.radius) {
                    selectedNode = node
                    invalidate()
                    return true
                }
            }
            selectedNode = null
            invalidate()
        }
        return true
    }

    /**
     * 简易力导向布局，自动排列节点
     */
    fun applyForceDirectedLayout(iterations: Int = 50) {
        if (nodes.isEmpty()) return

        val nodeMap = mutableMapOf<String, Node>()
        for (n in nodes) nodeMap[n.id] = n

        // 初始化位置（如果未设置）
        for (i in nodeMap.keys.indices) {
            val node = nodeMap.values.toList()[i]
            if (node.x == 0f && node.y == 0f) {
                val cx = width / 2f
                val cy = height / 2f
                val angle = 2 * Math.PI * i / nodes.size
                nodeMap[node.id] = node.copy(
                    x = cx + 200f * Math.cos(angle).toFloat(),
                    y = cy + 200f * Math.sin(angle).toFloat()
                )
            }
        }

        val k = Math.sqrt((width * height) / nodes.size.toDouble()).toFloat() * 0.5f

        for (iter in 0 until iterations) {
            val forceX = mutableMapOf<String, Float>()
            val forceY = mutableMapOf<String, Float>()
            for (node in nodeMap.keys) {
                forceX[node] = 0f
                forceY[node] = 0f
            }

            // 斥力（所有节点对）
            val nodeList = nodeMap.values.toList()
            for (i in nodeList.indices) {
                for (j in i + 1 until nodeList.size) {
                    val a = nodeList[i]
                    val b = nodeList[j]
                    val dx = a.x - b.x
                    val dy = a.y - b.y
                    val dist = kotlin.math.sqrt((dx * dx + dy * dy).toDouble()).toFloat()
                    val force = k * k / maxOf(dist, 1f)
                    val fx = force * dx / maxOf(dist, 1f)
                    val fy = force * dy / maxOf(dist, 1f)

                    forceX[a.id] = (forceX[a.id] ?: 0f) + fx
                    forceY[a.id] = (forceY[a.id] ?: 0f) + fy
                    forceX[b.id] = (forceX[b.id] ?: 0f) - fx
                    forceY[b.id] = (forceY[b.id] ?: 0f) - fy
                }
            }

            // 引力（有边的节点对）
            for (edge in edges) {
                val a = nodeMap[edge.from.id] ?: continue
                val b = nodeMap[edge.to.id] ?: continue
                val dx = a.x - b.x
                val dy = a.y - b.y
                val dist = kotlin.math.sqrt((dx * dx + dy * dy).toDouble()).toFloat()
                val force = dist / k
                val fx = force * dx / maxOf(dist, 1f)
                val fy = force * dy / maxOf(dist, 1f)

                forceX[a.id] = (forceX[a.id] ?: 0f) - fx
                forceY[a.id] = (forceY[a.id] ?: 0f) - fy
                forceX[b.id] = (forceX[b.id] ?: 0f) + fx
                forceY[b.id] = (forceY[b.id] ?: 0f) + fy
            }

            // 应用力
            for ((id, fx) in forceX) {
                val fy = forceY[id] ?: 0f
                val node = nodeMap[id] ?: continue
                val len = kotlin.math.sqrt((fx * fx + fy * fy).toDouble()).toFloat()
                val displacement = minOf(len, 5f)
                nodeMap[id] = node.copy(
                    x = node.x + fx / maxOf(len, 1f) * displacement,
                    y = node.y + fy / maxOf(len, 1f) * displacement
                )
            }
        }

        var minX = Float.MAX_VALUE
        var minY = Float.MAX_VALUE
        var maxX = 0f
        var maxY = 0f
        for (node in nodeMap.values) {
            minX = minOf(minX, node.x)
            minY = minOf(minY, node.y)
            maxX = maxOf(maxX, node.x)
            maxY = maxOf(maxY, node.y)
        }
        val offsetX = 50f - minX
        val offsetY = 50f - minY
        for ((id, node) in nodeMap) {
            nodeMap[id] = node.copy(x = node.x + offsetX, y = node.y + offsetY)
        }

        nodes = nodeMap.values.toList()
        invalidate()
    }
}
