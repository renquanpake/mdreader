package com.mdreader.database

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "file_table")
data class FileEntity(
    @PrimaryKey val filePath: String,
    val fileName: String,
    val modifyTime: Long,
    val fileSize: Long
)
